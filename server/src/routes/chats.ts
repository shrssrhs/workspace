import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { config } from '../config.ts';
import { all, get, parseJson, run, tx } from '../db.ts';
import { ApiError } from '../errors.ts';
import { requireAuth, type AuthContext } from '../http-auth.ts';
import { newId, nowIso } from '../ids.ts';
import { decryptSecret, keyHint, redactSecrets } from '../security.ts';
import { modelCostMicros, formatMicrosUsd } from '../money.ts';
import { availableBalanceMicros, recordAudit } from '../runs.ts';
import { parseBody, intParam } from '../validate.ts';
import { getAccountRow, type AccountRow } from '../accounts.ts';
import { cloudModelPricing, findCloudModel,discoverLocal, refreshRouter } from '../catalog.ts';
import { getCloudProvider, type ChatMessage, type ContentPart, type ModelEvent, type ModelRequest } from '../providers/chat.ts';
import { streamBuiltinDemo, streamLmStudio, streamOllama } from '../providers/local.ts';
import { providerServerKey } from './core.ts';
import { BUILTIN_CHAT_MODEL_ID } from './models.ts';
import type { ConversationDTO, MessageDTO, ModelCapabilities } from '../../../shared/types.ts';

interface ConvRow {
  id: string;
  account_id: string;
  project_id: string | null;
  title: string;
  model_id: string | null;
  comparison_json: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

interface MsgRow {
  id: string;
  conversation_id: string;
  parent_id: string | null;
  role: 'user' | 'assistant' | 'system';
  content: string;
  model_id: string | null;
  model_label: string | null;
  branch_index: number;
  status: 'complete' | 'streaming' | 'stopped' | 'error';
  error: string | null;
  usage_json: string | null;
  cost_micros: number;
  cost_source: string | null;
  created_at: string;
  updated_at: string;
}

interface AttRow {
  id: string;
  account_id: string;
  conversation_id: string;
  message_id: string | null;
  name: string;
  media_type: string;
  size_bytes: number;
  data_base64: string;
  created_at: string;
}

interface ActiveStream {
  controller: AbortController;
  abortReason: 'user' | 'disconnect' | null;
  conversationId: string;
  messageId: string;
}

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
const MAX_ATTACHMENTS = 4;
const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;

function sniffImage(buf: Buffer): string | null {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 6 && buf.subarray(0, 4).toString('ascii') === 'GIF8') return 'image/gif';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}

function convRow(accountId: string, id: string): ConvRow {
  const row = get<ConvRow>('SELECT * FROM conversations WHERE id = ? AND account_id = ?', id, accountId);
  if (!row) throw new ApiError(404, 'conversation_not_found', 'Диалог не найден');
  return row;
}

function convToDTO(row: ConvRow): ConversationDTO {
  const project = row.project_id
    ? get<{ name: string }>('SELECT name FROM projects WHERE id = ?', row.project_id)
    : undefined;
  const last = get<{ content: string }>(
    "SELECT content FROM messages WHERE conversation_id = ? AND content != '' ORDER BY created_at DESC, rowid DESC LIMIT 1",
    row.id,
  );
  const count = get<{ c: number }>('SELECT COUNT(*) AS c FROM messages WHERE conversation_id = ?', row.id)?.c ?? 0;
  return {
    id: row.id,
    projectId: row.project_id,
    projectName: project?.name ?? null,
    title: row.title,
    modelId: row.model_id,
    comparison: parseJson<string[] | null>(row.comparison_json, null),
    archivedAt: row.archived_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    preview: last ? last.content.replace(/\s+/g, ' ').slice(0, 140) : null,
    messageCount: count,
  };
}

function attachmentsByMessage(conversationId: string): Map<string, AttRow[]> {
  const rows = all<AttRow>('SELECT * FROM chat_attachments WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC', conversationId);
  const map = new Map<string, AttRow[]>();
  for (const r of rows) {
    if (!r.message_id) continue;
    const list = map.get(r.message_id) ?? [];
    list.push(r);
    map.set(r.message_id, list);
  }
  return map;
}

function attachMeta(rows: AttRow[] | undefined): MessageDTO['attachments'] {
  return rows?.map((r) => ({ id: r.id, name: r.name, mediaType: r.media_type, sizeBytes: r.size_bytes }));
}

function msgRowToDTO(row: MsgRow, atts: AttRow[] | undefined, siblings: { count: number; index: number }): MessageDTO {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    parentId: row.parent_id,
    role: row.role,
    content: row.content,
    modelId: row.model_id,
    modelLabel: row.model_label,
    branchIndex: row.branch_index,
    status: row.status,
    error: row.error,
    usage: parseJson<MessageDTO['usage']>(row.usage_json, null),
    costMicros: row.cost_micros,
    costSource: row.cost_source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    siblings: siblings.count,
    siblingIndex: siblings.index,
    ...(atts && atts.length ? { attachments: attachMeta(atts) } : {}),
  };
}

function siblingInfo(allRows: MsgRow[], row: MsgRow): { count: number; index: number } {
  const same = allRows
    .filter((m) => m.parent_id === row.parent_id && m.role === row.role && m.conversation_id === row.conversation_id)
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  const idx = same.findIndex((m) => m.id === row.id);
  return { count: same.length, index: idx < 0 ? 1 : idx + 1 };
}

function conversationDetail(accountId: string, id: string) {
  const conv = convRow(accountId, id);
  const rows = all<MsgRow>('SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC', id);
  const atts = attachmentsByMessage(id);
  return {
    conversation: convToDTO(conv),
    messages: rows.map((r) => msgRowToDTO(r, atts.get(r.id), siblingInfo(rows, r))),
  };
}

function getMsgRow(conversationId: string, messageId: string): MsgRow | undefined {
  return get<MsgRow>('SELECT * FROM messages WHERE id = ? AND conversation_id = ?', messageId, conversationId);
}

function pathToRoot(rows: MsgRow[], leafId: string): MsgRow[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const path: MsgRow[] = [];
  let cur = byId.get(leafId);
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    path.push(cur);
    cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
  }
  return path.reverse();
}

// ---------- Модели ----------

interface ResolvedModel {
  ok: boolean;
  errorCode?: string;
  errorMessage?: string;
  modelId: string;
  kind: 'builtin' | 'local' | 'cloud';
  provider: string;
  label: string;
  capabilities: ModelCapabilities;
  mode: 'builtin' | 'local' | 'byok' | 'platform' | 'none';
  pricing: { inputMicros: number | null; outputMicros: number | null; requestMicros?: number; source: string; updatedAt: string };
  apiKey?: string;
  baseUrl?: string;
  runtime?: 'lmstudio' | 'ollama';
  requestMaxOutputTokens: number;
}

function resolveModel(account: AccountRow, modelId: string,mode?:'byok'|'platform'): ResolvedModel {
  const base = {
    modelId,
    capabilities: { vision: false, tools: false, streaming: true, contextWindow: null, maxOutputTokens: null } as ModelCapabilities,
    pricing: { inputMicros: null, outputMicros: null, source: '', updatedAt: '' },
    requestMaxOutputTokens: 2048,
  };
  if (modelId === BUILTIN_CHAT_MODEL_ID) {
    return {
      ...base,
      ok: true,
      kind: 'builtin',
      provider: 'workspace',
      label: 'Демо-ответчик (не языковая модель)',
      mode: 'builtin',
      capabilities: { vision: false, tools: false, streaming: true, contextWindow: 8192, maxOutputTokens: 1024 },
      pricing: { inputMicros: 0, outputMicros: 0, source: 'Встроенный демо-ответчик · без вызовов LLM', updatedAt: '2025-06-10' },
      requestMaxOutputTokens: 1024,
    };
  }
  if (modelId.startsWith('lmstudio:') || modelId.startsWith('ollama:')) {
    const runtime = modelId.startsWith('lmstudio:') ? 'lmstudio' : 'ollama';
    const name = modelId.slice(runtime.length + 1);
    if (!name) {
      return { ...base, ok: false, kind: 'local', provider: runtime, label: modelId, mode: 'none', errorCode: 'model_not_found', errorMessage: 'Не указано имя локальной модели.' };
    }
    return {
      ...base,
      ok: true,
      kind: 'local',
      provider: runtime,
      runtime,
      label: runtime === 'lmstudio' ? `LM Studio · ${name}` : `Ollama · ${name}`,
      mode: 'local',
      pricing: { inputMicros: 0, outputMicros: 0, source: runtime === 'lmstudio' ? 'LM Studio · собственное оборудование' : 'Ollama · собственное оборудование', updatedAt: nowIso().slice(0, 10) },
      capabilities: { vision: /(llava|vision|vl\b|gemma3|pixtral|minicpm-v)/i.test(name), tools: false, streaming: true, contextWindow: null, maxOutputTokens: null },
      requestMaxOutputTokens: 2048,
    };
  }
  const seed = findCloudModel(modelId);
  if (!seed) {
    return { ...base, ok: false, kind: 'cloud', provider: 'unknown', label: modelId, mode: 'none', errorCode: 'model_not_found', errorMessage: `Модель «${modelId}» не найдена в каталоге.` };
  }
  const pricing = cloudModelPricing(seed);
  const own = get<{ key_ciphertext: string }>('SELECT key_ciphertext FROM provider_credentials WHERE account_id = ? AND provider = ?', account.id, seed.provider);
  let ownKey: string | null = null;
  if (own) {
    try {
      ownKey = decryptSecret(own.key_ciphertext);
    } catch {
      ownKey = null;
    }
  }
  const serverKey = account.is_local?providerServerKey(seed.provider):'';
  const pricesKnown = pricing.inputPerMillionMicros !== null && pricing.outputPerMillionMicros !== null;
  const resolved: ResolvedModel = {
    ...base,
    ok: false,
    kind: 'cloud',
    provider: seed.provider,
    label: seed.label,
    capabilities: seed.capabilities,
    requestMaxOutputTokens: Math.min(seed.capabilities.maxOutputTokens ?? 2048, 2048),
    pricing: {
      inputMicros: pricing.inputPerMillionMicros,
      requestMicros: pricing.requestMicros ?? 0,
      outputMicros: pricing.outputPerMillionMicros,
      source: pricing.source,
      updatedAt: pricing.updatedAt,
    },
    mode: 'none',
  };
  if(mode==='byok'&&!ownKey)return {...resolved,errorCode:'key_required',errorMessage:'Свой ключ недоступен. Запрос не отправлен.'}
  if (ownKey&&mode!=='platform') {
    return { ...resolved, ok: true, mode: 'byok', apiKey: ownKey, baseUrl: undefined };
  }
  if (!serverKey) {
    return {
      ...resolved,
      ok: false,
      errorCode: 'provider_key_missing',
      errorMessage: `${seed.providerLabel}: нет ключа. Добавьте свой ключ в «Профиль → Подключения» — запрос не отправлялся.`,
    };
  }
  if (!pricesKnown) {
    return {
      ...resolved,
      ok: false,
      errorCode: 'price_unknown',
      errorMessage: `${seed.providerLabel}: цена модели «${seed.label}» в каталоге — «Нет данных». Оплата с баланса невозможна; используйте свой ключ. Запрос не отправлялся.`,
    };
  }
  return { ...resolved, ok: true, mode: 'platform', apiKey: serverKey };
}

function estimateInputTokens(messages: ChatMessage[]): number {
  let tokens = 24;
  for (const m of messages) {
    if (typeof m.content === 'string') {
      tokens += Math.ceil(m.content.length / 3) + 8;
    } else {
      for (const part of m.content) {
        if (part.type === 'text') tokens += Math.ceil(part.text.length / 3) + 6;
        else tokens += 1500;
      }
    }
  }
  return tokens;
}

function estimateOutputTokens(text: string): number {
  return text.length ? Math.ceil(text.length / 3) : 0;
}

function buildProviderMessages(
  path: MsgRow[],
  atts: Map<string, AttRow[]>,
  caps: ModelCapabilities,
): { messages: ChatMessage[]; hasImages: boolean; unsupportedImages: boolean } {
  const messages: ChatMessage[] = [];
  let hasImages = false;
  let unsupportedImages = false;
  for (const m of path) {
    if (m.role === 'system') continue;
    const files = atts.get(m.id) ?? [];
    if (m.role === 'assistant') {
      if (m.status === 'error' || !m.content.trim()) continue;
      messages.push({ role: 'assistant', content: m.content });
      continue;
    }
    if (files.length && !caps.vision) {
      unsupportedImages = true;
      continue;
    }
    if (files.length) {
      hasImages = true;
      const parts: ContentPart[] = [];
      if (m.content.trim()) parts.push({ type: 'text', text: m.content });
      for (const f of files) parts.push({ type: 'image', mediaType: f.media_type, dataBase64: f.data_base64 });
      messages.push({ role: 'user', content: parts });
    } else {
      messages.push({ role: 'user', content: m.content });
    }
  }
  return { messages, hasImages, unsupportedImages };
}

// ---------- Создание диалогов ----------

function validateComparison(list: unknown): string[] | null {
  if (list === null || list === undefined) return null;
  if (!Array.isArray(list)) return null;
  const ids = [...new Set(list.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 200))];
  return ids.length >= 2 && ids.length <= 3 ? ids : null;
}

export async function registerChatRoutes(app: FastifyInstance): Promise<void> {
  const active = new Map<string, ActiveStream>();
  // Потоки, прерванные перезапуском сервера, не должны оставаться «вечно streaming».
  const bootNow = nowIso();
  run("UPDATE messages SET status = 'stopped', error = COALESCE(error, 'Поток прерван перезапуском сервера'), updated_at = ? WHERE status = 'streaming'", bootNow);
  run("UPDATE budget_holds SET released_at = ? WHERE kind = 'chat' AND released_at IS NULL", bootNow);
  run('DELETE FROM chat_attachments WHERE message_id IS NULL');

  app.addHook('onClose', async () => {
    for (const s of active.values()) {
      s.abortReason = s.abortReason ?? 'disconnect';
      s.controller.abort();
    }
    active.clear();
  });

  async function listConversations(auth: AuthContext, query: { q?: string; archived?: string; limit?: string }) {
    const archived = query.archived === '1' ? 1 : query.archived === 'all' ? -1 : 0;
    const limit = intParam(query.limit, 60, 1, 200);
    const rows = all<ConvRow>(
      `SELECT * FROM conversations WHERE account_id = ? ${archived === -1 ? '' : 'AND (archived_at IS NULL) = ?'} ORDER BY updated_at DESC LIMIT ?`,
      auth.account.id,
      ...(archived === -1 ? [] : [archived === 1 ? 0 : 1]),
      limit,
    );
    const q = (query.q ?? '').trim().toLowerCase();
    if (!q) return rows.map(convToDTO);
    return rows
      .filter((r) => {
        if (r.title.toLowerCase().includes(q)) return true;
        if (r.model_id?.toLowerCase().includes(q)) return true;
        const msg = get<{ id: string }>(
          "SELECT id FROM messages WHERE conversation_id = ? AND lower(content) LIKE '%' || ? || '%' LIMIT 1",
          r.id,
          q,
        );
        return !!msg;
      })
      .map(convToDTO);
  }

  // ---------- Диалоги ----------

  app.get('/api/conversations', async (req) => {
    const auth = requireAuth(req);
    const q = req.query as { q?: string; archived?: string; limit?: string };
    return { conversations: await listConversations(auth, q) };
  });

  app.post('/api/conversations/import', {bodyLimit: 1_000_000}, async (req, reply) => {
    const auth = requireAuth(req);
    const model = z.string().max(200).regex(/^[~\w.-]+\/[\w.:@/~-]+$/);
    const body = parseBody(z.object({
      modelId: model,
      messages: z.array(z.object({
        user: z.boolean(), text: z.string().min(1).max(100_000), label: z.string().max(200),
      })).min(1).max(500),
    }), req.body);
    if (!body.messages[0]?.user || body.messages.some(m=>m.text.includes('sk-or-') || m.label.includes('sk-or-')) || body.modelId.includes('sk-or-'))
      throw new ApiError(400,'invalid_import','Проверьте историю чата перед переносом.');
    const id = newId('cnv'), now = nowIso();
    tx(()=>{
      run(`INSERT INTO conversations (id,account_id,title,model_id,created_at,updated_at) VALUES (?,?,?,?,?,?)`,
        id, auth.account.id, 'Windows · '+body.messages[0]!.text.slice(0,96), body.modelId,now,now);
      let parent:string|null=null;
      for (const m of body.messages) {
        const mid=newId('msg');
        run(`INSERT INTO messages (id,conversation_id,parent_id,role,content,model_id,model_label,branch_index,status,created_at,updated_at)
             VALUES (?,?,?,?,?,?,?,0,'complete',?,?)`,
          mid,id,parent,m.user?'user':'assistant',m.text,m.user?null:m.label,m.user?null:m.label,now,now);
        parent=mid;
      }
    });
    reply.code(201);
    return conversationDetail(auth.account.id,id);
  });

  app.post('/api/conversations', async (req, reply) => {
    const auth = requireAuth(req);
    const body = parseBody(
      z.object({
        title: z.string().trim().min(1).max(120).optional(),
        modelId: z.string().max(200).optional(),
        comparison: z.array(z.string().min(1).max(200)).max(3).optional(),
        projectId: z.string().max(80).nullable().optional(),
      }),
      req.body,
    );
    let projectId: string | null = null;
    if (body.projectId) {
      const prj = get<{ id: string }>('SELECT id FROM projects WHERE id = ? AND account_id = ?', body.projectId, auth.account.id);
      if (!prj) throw new ApiError(404, 'project_not_found', 'Проект не найден');
      projectId = prj.id;
    }
    const comparison = body.comparison ? validateComparison(body.comparison) : null;
    if (body.comparison && !comparison) throw new ApiError(400, 'invalid_comparison', 'Для сравнения выберите 2 или 3 разные модели.');
    const now = nowIso();
    const id = newId('cnv');
    const modelId = comparison ? comparison[0]! : (body.modelId ?? BUILTIN_CHAT_MODEL_ID).slice(0, 200);
    run(
      `INSERT INTO conversations (id, account_id, project_id, title, model_id, comparison_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      auth.account.id,
      projectId,
      (body.title ?? 'Новый чат').slice(0, 120),
      modelId,
      comparison ? JSON.stringify(comparison) : null,
      now,
      now,
    );
    reply.code(201);
    return { conversation: convToDTO(convRow(auth.account.id, id)) };
  });

  app.get('/api/conversations/:id', async (req) => {
    const auth = requireAuth(req);
    const { id } = req.params as { id: string };
    return conversationDetail(auth.account.id, id);
  });

  app.patch('/api/conversations/:id', async (req) => {
    const auth = requireAuth(req);
    const { id } = req.params as { id: string };
    const conv = convRow(auth.account.id, id);
    const body = parseBody(
      z.object({
        title: z.string().trim().min(1).max(120).optional(),
        modelId: z.string().max(200).optional(),
        comparison: z.array(z.string().min(1).max(200)).max(3).nullable().optional(),
        archived: z.boolean().optional(),
        projectId: z.string().max(80).nullable().optional(),
      }),
      req.body,
    );
    const sets: string[] = [];
    const params: unknown[] = [];
    if (body.title !== undefined) {
      sets.push('title = ?');
      params.push(body.title);
    }
    if (body.modelId !== undefined) {
      const exists = get<MsgRow>('SELECT * FROM messages WHERE conversation_id = ? LIMIT 1', id);
      sets.push('model_id = ?');
      params.push(body.modelId);
      if (exists) {
        recordAudit(auth.account.id, 'user', 'conversation.model_changed', 'conversation', id, { modelId: body.modelId });
      }
    }
    if (body.comparison !== undefined) {
      if (body.comparison === null) {
        sets.push('comparison_json = NULL');
      } else {
        const valid = validateComparison(body.comparison);
        if (!valid) throw new ApiError(400, 'invalid_comparison', 'Для сравнения выберите 2 или 3 разные модели.');
        sets.push('comparison_json = ?');
        params.push(JSON.stringify(valid));
      }
    }
    if (body.archived !== undefined) {
      sets.push('archived_at = ?');
      params.push(body.archived ? nowIso() : null);
    }
    if (body.projectId !== undefined) {
      if (body.projectId === null) {
        sets.push('project_id = NULL');
      } else {
        const prj = get<{ id: string }>('SELECT id FROM projects WHERE id = ? AND account_id = ?', body.projectId, auth.account.id);
        if (!prj) throw new ApiError(404, 'project_not_found', 'Проект не найден');
        sets.push('project_id = ?');
        params.push(prj.id);
      }
    }
    sets.push('updated_at = ?');
    params.push(nowIso());
    run(`UPDATE conversations SET ${sets.join(', ')} WHERE id = ? AND account_id = ?`, ...params, conv.id, auth.account.id);
    return { conversation: convToDTO(convRow(auth.account.id, id)) };
  });

  app.delete('/api/conversations/:id', async (req) => {
    const auth = requireAuth(req);
    const { id } = req.params as { id: string };
    convRow(auth.account.id, id);
    for (const s of active.values()) {
      if (s.conversationId === id) {
        throw new ApiError(409,'streaming','Сначала остановите поток ответа.');
      }
    }
    tx(() => {
      run('DELETE FROM chat_attachments WHERE conversation_id = ? AND account_id = ?', id, auth.account.id);
      run('DELETE FROM messages WHERE conversation_id = ?', id);
      run('DELETE FROM conversations WHERE id = ? AND account_id = ?', id, auth.account.id);
    });
    return { ok: true };
  });

  // Продолжить выбранную ветку в отдельном диалоге
  app.post('/api/conversations/:id/branch', async (req) => {
    const auth = requireAuth(req);
    const { id } = req.params as { id: string };
    const conv = convRow(auth.account.id, id);
    const body = parseBody(z.object({ messageId: z.string().min(1).max(80), title: z.string().trim().max(120).optional() }), req.body);
    const rows = all<MsgRow>('SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC', id);
    const leaf = rows.find((r) => r.id === body.messageId);
    if (!leaf) throw new ApiError(404, 'message_not_found', 'Сообщение не найдено в диалоге');
    const path = pathToRoot(rows, leaf.id);
    const atts = attachmentsByMessage(id);
    const newConvId = newId('cnv');
    const now = nowIso();
    tx(() => {
      run(
        `INSERT INTO conversations (id, account_id, project_id, title, model_id, comparison_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?, ?)`,
        newConvId,
        auth.account.id,
        conv.project_id,
        (body.title ?? `${conv.title} · ветка`).slice(0, 120),
        leaf.model_id ?? conv.model_id,
        now,
        now,
      );
      const idMap = new Map<string, string>();
      for (const m of path) {
        const nid = newId('msg');
        idMap.set(m.id, nid);
        run(
          `INSERT INTO messages (id, conversation_id, parent_id, role, content, model_id, model_label, branch_index, status, error, usage_json, cost_micros, cost_source, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          nid,
          newConvId,
          m.parent_id ? (idMap.get(m.parent_id) ?? null) : null,
          m.role,
          m.content,
          m.model_id,
          m.model_label,
          m.branch_index,
          m.status === 'streaming' ? 'stopped' : m.status,
          m.error,
          m.usage_json,
          m.cost_micros,
          m.cost_source,
          m.created_at,
          m.updated_at,
        );
        for (const a of atts.get(m.id) ?? []) {
          run(
            `INSERT INTO chat_attachments (id, account_id, conversation_id, message_id, name, media_type, size_bytes, data_base64, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            newId('att'),
            auth.account.id,
            newConvId,
            nid,
            a.name,
            a.media_type,
            a.size_bytes,
            a.data_base64,
            a.created_at,
          );
        }
      }
    });
    return conversationDetail(auth.account.id, newConvId);
  });

  // ---------- Вложения ----------

  app.get('/api/attachments/:id', async (req, reply) => {
    const auth = requireAuth(req);
    const { id } = req.params as { id: string };
    const row = get<AttRow>('SELECT * FROM chat_attachments WHERE id = ? AND account_id = ?', id, auth.account.id);
    if (!row) throw new ApiError(404, 'attachment_not_found', 'Вложение не найдено');
    reply
      .header('Content-Type', row.media_type)
      .header('Content-Disposition', `inline; filename="${row.name.replace(/[^a-zA-Z0-9._-]/g, '_')}"`)
      .header('Cache-Control', 'private, no-store');
    return reply.send(Buffer.from(row.data_base64, 'base64'));
  });

  // ---------- Потоковый ответ ----------

  const streamSchema = z.object({
    research:z.boolean().optional(),
    modes:z.record(z.string(),z.enum(['byok','platform'])).optional(),
    content: z.string().max(16_000).optional(),
    parentId: z.string().max(80).nullable().optional(),
    userMessageId: z.string().max(80).optional(),
    modelIds: z.array(z.string().min(1).max(200)).min(1).max(3).optional(),
    attachments: z
      .array(
        z.object({
          name: z.string().trim().min(1).max(120),
          mediaType: z.enum(IMAGE_TYPES),
          dataBase64: z.string().min(16).max(4_000_000),
        }),
      )
      .max(MAX_ATTACHMENTS)
      .optional(),
  });

  app.post('/api/conversations/:id/messages/stream', { bodyLimit: 14 * 1024 * 1024 }, async (req: FastifyRequest, reply: FastifyReply) => {
    const auth = requireAuth(req);
    const { id } = req.params as { id: string };
    const conv = convRow(auth.account.id, id);
    const body = parseBody(streamSchema, req.body);
    const accountId=auth.account.id
    const requested=body.modelIds??parseJson<string[]|null>(conv.comparison_json,null)??[conv.model_id??'']
    if (requested.some(id => id.includes('/'))) await refreshRouter();
    const local=requested.some(id=>/^(lmstudio|ollama):/.test(id))
    if(local&&!auth.account.is_local)throw new ApiError(403,'owner_only','Модели сервера доступны локальному владельцу.')
    const installed=local?(await discoverLocal()).flatMap(r=>r.models):[]
    const account=getAccountRow(accountId)!
    if(body.research){
      const model=requested[0];
      if(body.modelIds?.length!==1 || !model || body.modes?.[model]!=='byok' || findCloudModel(model)?.provider!=='openrouter'){
        throw new ApiError(400,'research_model','Research: выберите одну модель OpenRouter и свой ключ.');
      }
    }
    convRow(accountId,id)

    // 1) Пользовательское сообщение (новое или существующее для повтора)
    let userMsg: MsgRow;
    let incoming: { name: string; mediaType: string; dataBase64: string; sizeBytes: number }[] = [];
    let createdUser = false;
    let userContent = '';

    if (body.userMessageId) {
      const existing = getMsgRow(id, body.userMessageId);
      if (!existing || existing.role !== 'user') throw new ApiError(404, 'message_not_found', 'Сообщение для повтора не найдено');
      userMsg = existing;
      userContent = userMsg.content;
    } else {
      userContent = (body.content ?? '').trim();
      if (userContent.includes('sk-or-')) throw new ApiError(400, 'possible_api_key', 'Укажите ключ в разделе OpenRouter, а не в чате.');
      if (!userContent) throw new ApiError(400, 'empty_message', 'Введите сообщение.');
      // Проверяем вложения до создания записей
      for (const a of body.attachments ?? []) {
        let b64 = a.dataBase64;
        const comma = b64.indexOf(',');
        if (b64.startsWith('data:') && comma > 0) b64 = b64.slice(comma + 1);
        if (!/^[A-Za-z0-9+/=\r\n]+$/.test(b64)) throw new ApiError(400, 'invalid_attachment', `Вложение «${a.name}»: некорректные данные изображения.`);
        const buf = Buffer.from(b64, 'base64');
        if (buf.length === 0) throw new ApiError(400, 'invalid_attachment', `Вложение «${a.name}» пустое.`);
        if (buf.length > MAX_ATTACHMENT_BYTES) {
          throw new ApiError(413, 'attachment_too_large', `Вложение «${a.name}» больше ${Math.round(MAX_ATTACHMENT_BYTES / 1024 / 1024)} МБ.`);
        }
        const sniffed = sniffImage(buf);
        if (sniffed !== a.mediaType) {
          throw new ApiError(400, 'invalid_attachment', `Вложение «${a.name}» не является изображением заявленного типа ${a.mediaType}.`);
        }
        incoming.push({ name: a.name, mediaType: a.mediaType, dataBase64: buf.toString('base64'), sizeBytes: buf.length });
      }
      if (incoming.reduce((s, a) => s + a.sizeBytes, 0) > 6 * 1024 * 1024) {
        throw new ApiError(413, 'attachments_too_large', 'Суммарный размер вложений больше 6 МБ.');
      }
      let parentId: string | null = body.parentId ?? null;
      if (body.parentId) {
        const p = getMsgRow(id, body.parentId);
        if (!p) throw new ApiError(400, 'parent_not_found', 'Родительское сообщение не найдено в диалоге.');
      } else if (body.parentId === undefined) {
        const latest = get<MsgRow>('SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1', id);
        parentId = latest?.id ?? null;
      }
      const created = tx(() => {
        const siblings = get<{ c: number }>(
          "SELECT COUNT(*) AS c FROM messages WHERE conversation_id = ? AND role = 'user' AND ((parent_id IS NULL AND ? IS NULL) OR parent_id = ?)",
          id,
          parentId,
          parentId,
        )!.c;
        const now = nowIso();
        const mid = newId('msg');
        run(
          `INSERT INTO messages (id, conversation_id, parent_id, role, content, branch_index, status, created_at, updated_at)
           VALUES (?, ?, ?, 'user', ?, ?, 'complete', ?, ?)`,
          mid,
          id,
          parentId,
          userContent.slice(0, 16_000),
          siblings,
          now,
          now,
        );
        for (const a of incoming) {
          run(
            `INSERT INTO chat_attachments (id, account_id, conversation_id, message_id, name, media_type, size_bytes, data_base64, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            newId('att'),
            auth.account.id,
            id,
            mid,
            a.name,
            a.mediaType,
            a.sizeBytes,
            a.dataBase64,
            now,
          );
        }
        // Заголовок и активная модель
        const fresh = convRow(auth.account.id, id);
        const autoTitle = ['Новый чат', 'New chat', ''].includes(fresh.title.trim());
        if (autoTitle) {
          run('UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?', userContent.replace(/\s+/g, ' ').slice(0, 60), now, id);
        } else {
          run('UPDATE conversations SET updated_at = ? WHERE id = ?', now, id);
        }
        return get<MsgRow>('SELECT * FROM messages WHERE id = ?', mid)!;
      });
      userMsg = created;
      createdUser = true;
      incoming = [];
    }

    // 2) Выбор моделей
    const freshConv = convRow(auth.account.id, id);
    const convComparison = parseJson<string[] | null>(freshConv.comparison_json, null);
    let modelIds: string[];
    if (body.modelIds && body.modelIds.length) {
      modelIds = [...new Set(body.modelIds)];
      if (body.userMessageId && body.modelIds.length > 1 && (body.modelIds.length < 2 || body.modelIds.length > 3)) {
        throw new ApiError(400, 'invalid_comparison', 'Для сравнения выберите 2 или 3 разные модели.');
      }
    } else if (convComparison && convComparison.length >= 2 && !body.userMessageId) {
      modelIds = convComparison;
    } else {
      modelIds = [freshConv.model_id ?? BUILTIN_CHAT_MODEL_ID];
    }
    if (modelIds.length > 3) throw new ApiError(400, 'invalid_comparison', 'Сравнивать можно не более 3 моделей.');
    if (!body.userMessageId) {
      const comparison = modelIds.length > 1 ? modelIds : null;
      run(
        'UPDATE conversations SET model_id = ?, comparison_json = ?, updated_at = ? WHERE id = ?',
        modelIds[0]!,
        comparison ? JSON.stringify(comparison) : null,
        nowIso(),
        id,
      );
    } else if (modelIds.length > 1) {
      run('UPDATE conversations SET comparison_json = ?, updated_at = ? WHERE id = ?', JSON.stringify(modelIds), nowIso(), id);
    }

    // 3) Контекст и проверка моделей
    const allRows = all<MsgRow>('SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC', id);
    const atts = attachmentsByMessage(id);
    const path = pathToRoot(allRows, userMsg.id);
    const resolved = modelIds.map((mid) => {
      const r=resolveModel(account,mid,body.modes?.[mid])
      if(r.kind==='local'){
        const model=installed.find(m=>m.id===mid)
        if(!model)return {...r,ok:false,errorCode:'offline',errorMessage:'Модель не найдена в локальном рантайме.'}
        r.capabilities=model.capabilities
      }
      return r
    });

    interface Prepared {
      r: ResolvedModel;
      messages: ChatMessage[];
      inputEstimate: number;
      holdAmount: number;
      holdId: string | null;
      errorCode?: string;
      errorMessage?: string;
    }
    const prepared: Prepared[] = resolved.map((r) => {
      const built = buildProviderMessages(path, atts, r.capabilities);
      const inputEstimate = estimateInputTokens(built.messages);
      let errorCode = r.errorCode;
      let errorMessage = r.errorMessage;
      if (r.ok && built.unsupportedImages) {
        errorCode = 'vision_unsupported';
        errorMessage = `${r.label} не поддерживает изображения. Уберите вложения или выберите модель с поддержкой изображений. Запрос не отправлялся.`;
      }
      let holdAmount = 0;
      if (r.ok && !errorCode && r.mode === 'platform') {
        holdAmount =
          modelCostMicros(
            { inputTokens: r.capabilities.contextWindow ?? 1_100_000, outputTokens: r.requestMaxOutputTokens },
            { inputPerMillionMicros: r.pricing.inputMicros ?? 0, outputPerMillionMicros: r.pricing.outputMicros ?? 0 },
          ) + (r.pricing.requestMicros ?? 0) + 1_000;
      }
      return { r, messages: built.messages, inputEstimate, holdAmount, holdId: null, errorCode, errorMessage };
    });

    const validColumns = prepared.filter((p) => !p.errorCode);
    const totalHolds = validColumns.reduce((s, p) => s + p.holdAmount, 0);
    if (totalHolds > 0) {
      if(totalHolds>account.spend_limit_micros) throw new ApiError(422,'spend_limit','Резерв превышает лимит расходов.');
      const available = availableBalanceMicros(account.id);
      if (available < totalHolds) {
        throw new ApiError(
          402,
          'insufficient_balance',
          `Недостаточно свободного баланса: доступно ${formatMicrosUsd(Math.max(0, available))}, для резерва верхней границы этого запроса нужно ${formatMicrosUsd(totalHolds)}. Пополните тестовый баланс или добавьте свой ключ провайдера.`,
          {
            availableMicros: available,
            requiredMicros: totalHolds,
            holds: validColumns.filter((p) => p.holdAmount > 0).map((p) => ({ modelId: p.r.modelId, holdMicros: p.holdAmount })),
          },
        );
      }
    }

    // 4) Создаём сообщения ассистентов и резервы (одной транзакцией)
    const assistantRows: { row: MsgRow; p: Prepared }[] = [];
    tx(() => {
      const now = nowIso();
      for (const p of prepared) {
        const siblings = get<{ c: number }>(
          "SELECT COUNT(*) AS c FROM messages WHERE conversation_id = ? AND role = 'assistant' AND parent_id = ?",
          id,
          userMsg.id,
        )!.c;
        const mid = newId('msg');
        run(
          `INSERT INTO messages (id, conversation_id, parent_id, role, content, model_id, model_label, branch_index, status, created_at, updated_at)
           VALUES (?, ?, ?, 'assistant', '', ?, ?, ?, 'streaming', ?, ?)`,
          mid,
          id,
          userMsg.id,
          p.r.modelId,
          p.r.label.slice(0, 120),
          siblings,
          now,
          now,
        );
        if (p.holdAmount > 0) {
          const hid = newId('hold');
          run(
            `INSERT INTO budget_holds (id, account_id, kind, reference_id, amount_micros, created_at) VALUES (?, ?, 'chat', ?, ?, ?)`,
            hid,
            account.id,
            id,
            p.holdAmount,
            now,
          );
          p.holdId = hid;
        }
        assistantRows.push({ row: get<MsgRow>('SELECT * FROM messages WHERE id = ?', mid)!, p });
      }
      run('UPDATE conversations SET updated_at = ? WHERE id = ?', now, id);
    });

    // 5) Поток NDJSON
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'private, no-store, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    raw.flushHeaders?.();
    let finished = false;
    const emit = (event: Record<string, unknown>) => {
      if (!raw.writableEnded) raw.write(JSON.stringify(event) + '\n');
    };

    const controllers: AbortController[] = [];
    const onClose = () => {
      if (finished) return;
      for (const c of controllers) {
        const entry = [...active.values()].find((s) => s.controller === c);
        if (entry && !entry.abortReason) entry.abortReason = 'disconnect';
        c.abort();
      }
    };
    raw.on('close', onClose);

    const freshUser = getMsgRow(id, userMsg.id)!;
    const rowsNow = all<MsgRow>('SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC', id);
    const attsNow = attachmentsByMessage(id);
    emit({
      type: 'user_message',
      created: createdUser,
      message: msgRowToDTO(freshUser, attsNow.get(freshUser.id), siblingInfo(rowsNow, freshUser)),
      conversation: convToDTO(convRow(auth.account.id, id)),
    });
    const plannedColumns = assistantRows.map(({ row, p }) => ({
      messageId: row.id,
      modelId: p.r.modelId,
      modelLabel: p.r.label,
      mode: p.r.mode,
      conversationId: id,
      holdMicros: p.holdAmount,
      attachmentsRecipients: (attsNow.get(userMsg.id)?.length ?? 0) > 0 ? p.r.capabilities.vision && !p.errorCode : false,
    }));
    emit({
      type: 'plan',
      sends: prepared.length,
      userMessages: createdUser ? 1 : 0,
      attachments: attsNow.get(userMsg.id)?.length ?? 0,
      attachmentRecipients: plannedColumns.filter((c) => c.attachmentsRecipients).length,
      columns: plannedColumns,
      reservedMicros: totalHolds,
    });

    const finalizeColumn = (
      entry: { row: MsgRow; p: Prepared },
      status: 'complete' | 'stopped' | 'error',
      text: string,
      usage: { inputTokens: number; outputTokens: number } | null,
      errorMessage: string | null,
    ) => {
      const { row, p } = entry;
      const r = p.r;
      const tokens = usage ?? {
        inputTokens: status === 'error' && !text ? 0 : p.inputEstimate,
        outputTokens: estimateOutputTokens(text),
      };
      const usageEstimated = !usage||r.kind==='builtin';
      const pricesKnown = r.pricing.inputMicros !== null && r.pricing.outputMicros !== null;
      const cost = pricesKnown
        ? modelCostMicros(tokens, { inputPerMillionMicros: r.pricing.inputMicros ?? 0, outputPerMillionMicros: r.pricing.outputMicros ?? 0 })
          + (status === 'complete' ? r.pricing.requestMicros ?? 0 : 0)
        : null;
      const now = nowIso();
      let chargedMicros = 0;
      let costSource: string = r.mode;
      const usageJson = JSON.stringify({ ...tokens, estimated: usageEstimated });
      let persistedCost = 0;

      if (r.mode === 'platform') {
        const hold = p.holdAmount;
        const rawCost = cost ?? 0;
        chargedMicros = Math.min(rawCost, hold);
        persistedCost = chargedMicros;
        costSource = 'platform';
        if (chargedMicros > 0) {
          tx(() => {
            const acc = get<{ balance_micros: number }>('SELECT balance_micros FROM accounts WHERE id = ?', account.id)!;
            const newBalance = Math.max(0, acc.balance_micros - chargedMicros);
            run('UPDATE accounts SET balance_micros = ? WHERE id = ?', newBalance, account.id);
            run(
              `INSERT INTO usage_entries (id, account_id, conversation_id, category, source, description, amount_micros, status, billable, model_id, provider, occurred_at, created_at, metadata_json)
               VALUES (?, ?, ?, 'model_platform', ?, ?, ?, 'confirmed', 1, ?, ?, ?, ?, ?)`,
              newId('use'),
              account.id,
              id,
              r.provider,
              `${r.label}: ${tokens.inputTokens} вх. / ${tokens.outputTokens} исх. токенов${usageEstimated ? ' (оценка)' : ''}${rawCost > hold ? ' · списание ограничено резервом' : ''}`,
              chargedMicros,
              r.modelId,
              r.provider,
              now,
              now,
              JSON.stringify({ messageId: row.id, tokens, usageEstimated, rawCostMicros: rawCost, holdMicros: hold, priceSource: r.pricing.source }),
            );
            run(
              `INSERT INTO ledger_entries (id, account_id, kind, amount_micros, balance_after_micros, description, reference_id, created_at)
               VALUES (?, ?, 'model_charge', ?, ?, ?, ?, ?)`,
              newId('led'),
              account.id,
              -chargedMicros,
              newBalance,
              `Модель ${r.label} · чат «${convRow(account.id, id).title}»`,
              row.id,
              now,
            );
          });
        }
      } else if (r.mode === 'byok') {
        costSource = cost === null ? 'byok_price_unknown' : 'byok';
        persistedCost = cost ?? 0;
        if (status !== 'error' && (tokens.inputTokens > 0 || tokens.outputTokens > 0)) {
          run(
            `INSERT INTO usage_entries (id, account_id, conversation_id, category, source, description, amount_micros, status, billable, model_id, provider, occurred_at, created_at, metadata_json)
             VALUES (?, ?, ?, 'model_byok', ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
            newId('use'),
            account.id,
            id,
            r.provider,
            `${r.label}: ${tokens.inputTokens} вх. / ${tokens.outputTokens} исх. · оплачено своим ключом (справочно)${cost === null ? ', цена неизвестна' : ''}`,
            cost ?? 0,
            cost === null ? 'reference_price_unknown' : 'reference',
            r.modelId,
            r.provider,
            now,
            now,
            JSON.stringify({ messageId: row.id, tokens, usageEstimated, priceSource: r.pricing.source }),
          );
        }
      } else {
        costSource = r.mode; // builtin | local
        persistedCost = 0;
      }
      if (p.holdId) {
        run('UPDATE budget_holds SET released_at = ? WHERE id = ? AND released_at IS NULL', now, p.holdId);
      }
      const finalStatus = status;
      run(
        'UPDATE messages SET content = ?, status = ?, error = ?, usage_json = ?, cost_micros = ?, cost_source = ?, updated_at = ? WHERE id = ?',
        text,
        finalStatus,
        errorMessage ? redactSecrets(r.apiKey?errorMessage.replaceAll(r.apiKey,'••••'):errorMessage).slice(0, 600) : null,
        usageJson,
        persistedCost,
        costSource,
        now,
        row.id,
      );
      run('UPDATE conversations SET updated_at = ? WHERE id = ?', now, id);
      return {
        finalRow: getMsgRow(id, row.id)!,
        usage: tokens,
        usageEstimated,
        costMicros: persistedCost,
        costSource,
        chargedMicros,
        mode: r.mode,
      };
    };

    const runColumn = async (entry: { row: MsgRow; p: Prepared }) => {
      const { row, p } = entry;
      const r = p.r;
      const finalRowDto = () => {
        const rws = all<MsgRow>('SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC', id);
        const rw = rws.find((m) => m.id === row.id)!;
        return msgRowToDTO(rw, attachmentsByMessage(id).get(rw.id), siblingInfo(rws, rw));
      };

      if (p.errorCode) {
        const fin = finalizeColumn(entry, 'error', '', null, p.errorMessage ?? 'Модель недоступна');
        emit({ type: 'error', messageId: row.id, modelId: r.modelId, message: finalRowDto(), error: { code: p.errorCode, message: fin.finalRow.error ?? p.errorMessage } });
        return;
      }

      const controller = new AbortController();
      controllers.push(controller);
      const streamEntry: ActiveStream = { controller, abortReason: null, conversationId: id, messageId: row.id };
      active.set(row.id, streamEntry);
      let text = '';
      let usage: { inputTokens: number; outputTokens: number } | null = null;
      let errorCode: string | null = null;
      let errorMessage: string | null = null;

      try {
        let iter: AsyncIterable<ModelEvent>;
        const request: ModelRequest = {
          modelId: r.modelId,
          messages: p.messages,
          maxOutputTokens: r.requestMaxOutputTokens,
        };
        if (r.kind === 'builtin') {
          iter = streamBuiltinDemo(request, controller.signal, config.demoStepMs);
        } else if (r.kind === 'local' && r.runtime === 'lmstudio') {
          iter = streamLmStudio(r.modelId.slice('lmstudio:'.length), request, controller.signal);
        } else if (r.kind === 'local' && r.runtime === 'ollama') {
          iter = streamOllama(r.modelId.slice('ollama:'.length), request, controller.signal);
        } else {
          const provider = getCloudProvider(r.provider);
          if (!provider) {
            errorCode = 'provider_unknown';
            errorMessage = `Провайдер ${r.provider} не поддерживается.`;
            iter = (async function* () {})();
          } else {
            const baseUrl =
              r.provider === 'openai' ? config.openaiBaseUrl : r.provider === 'anthropic' ? config.anthropicBaseUrl : config.openrouterBaseUrl;
            iter = provider.stream(request, controller.signal, { apiKey: r.apiKey ?? '', baseUrl, research:body.research });
          }
        }
        if (!errorCode) {
          for await (const ev of iter) {
            if (ev.type === 'text_delta') {
              if (streamEntry.abortReason) break;
              text += ev.delta;
              emit({ type: 'delta', messageId: row.id, modelId: r.modelId, delta: ev.delta });
            } else if (ev.type === 'usage') {
              usage = { inputTokens: ev.inputTokens, outputTokens: ev.outputTokens };
            } else if (ev.type === 'error') {
              errorCode = ev.code;
              errorMessage = ev.message;
              break;
            } else if (ev.type === 'done') {
              break;
            }
          }
        }
      } catch (err) {
        if (!streamEntry.abortReason) {
          errorCode = 'stream_failed';
          errorMessage = `${r.label}: ${redactSecrets(err instanceof Error ? err.message : 'неизвестная ошибка')}`;
        }
      }

      active.delete(row.id);
      let status: 'complete' | 'stopped' | 'error';
      if (errorCode && !text) status = 'error';
      else if (errorCode && text) status = 'error'; // частичный текст + ошибка
      else if (streamEntry.abortReason) status = 'stopped';
      else status = 'complete';
      if (status === 'error' && !errorMessage) errorMessage = 'Ошибка модели';

      const fin = finalizeColumn(entry, status, text, usage, errorMessage);
      if (status === 'error') {
        emit({
          type: 'error',
          messageId: row.id,
          modelId: r.modelId,
          message: finalRowDto(),
          error: { code: errorCode ?? 'provider_error', message: fin.finalRow.error ?? 'Ошибка модели' },
        });
      } else {
        emit({
          type: 'done',
          messageId: row.id,
          modelId: r.modelId,
          status,
          message: finalRowDto(),
          usage: fin.usage,
          usageEstimated: fin.usageEstimated,
          costMicros: fin.costMicros,
          costSource: fin.costSource,
          chargedMicros: fin.chargedMicros,
          mode: fin.mode,
        });
      }
    };

    try {
      const results=await Promise.allSettled(assistantRows.map((entry) => runColumn(entry)));
      results.forEach((result,i)=>{
        if(result.status==='fulfilled')return
        const mid=assistantRows[i].row.id
        active.delete(mid)
        run("UPDATE messages SET status='error',error='Не удалось завершить поток',updated_at=? WHERE id=? AND status='streaming'",nowIso(),mid)
        const message=getMsgRow(id,mid)
        if(message)emit({type:'error',messageId:mid,message:msgRowToDTO(message,undefined,{count:1,index:1})})
      })
    } finally {
      for (const entry of assistantRows) {
        if (entry.p.holdId) {
          try {
            run('UPDATE budget_holds SET released_at = COALESCE(released_at, ?) WHERE id = ?', nowIso(), entry.p.holdId);
          } catch {
            // ignore
          }
        }
      }
      finished = true;
      raw.off('close', onClose);
      emit({ type: 'conversation', conversation: convToDTO(convRow(auth.account.id, id)) });
      if (!raw.writableEnded) raw.end();
    }
  });

  // Остановка конкретного потокового ответа
  app.post('/api/conversations/:id/messages/:messageId/stop', async (req) => {
    const auth = requireAuth(req);
    const { id, messageId } = req.params as { id: string; messageId: string };
    convRow(auth.account.id, id);
    const msg = getMsgRow(id, messageId);
    if (!msg) throw new ApiError(404, 'message_not_found', 'Сообщение не найдено');
    if (msg.role !== 'assistant') throw new ApiError(400, 'not_assistant', 'Остановить можно только ответ модели.');
    const entry = active.get(messageId);
    if (entry) {
      entry.abortReason = 'user';
      entry.controller.abort();
      return { ok: true, stopping: true, messageId };
    }
    if (msg.status === 'streaming') {
      // Поток потерян (например, после перезапуска) — фиксируем остановку
      run("UPDATE messages SET status = 'stopped', error = COALESCE(error, 'Поток остановлен'), updated_at = ? WHERE id = ? AND status = 'streaming'", nowIso(), messageId);
      return { ok: true, stopping: false, messageId, note: 'Поток уже не активен на сервере; сообщение помечено остановленным.' };
    }
    return { ok: true, stopping: false, messageId, note: 'Ответ уже завершён.' };
  });

  // Пересчёт и проверка лимитов не нужны: стоимость фиксируется при завершении каждого ответа.
  app.get('/api/conversations/:id/usage', async (req) => {
    const auth = requireAuth(req);
    const { id } = req.params as { id: string };
    convRow(auth.account.id, id);
    const rows = all<{ cost_micros: number; cost_source: string | null; usage_json: string | null }>(
      "SELECT cost_micros, cost_source, usage_json FROM messages WHERE conversation_id = ? AND role = 'assistant'",
      id,
    );
    let costMicros = 0;
    let referenceMicros = 0;
    let billedMicros = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    for (const r of rows) {
      const u = parseJson<{ inputTokens?: number; outputTokens?: number } | null>(r.usage_json, null);
      inputTokens += u?.inputTokens ?? 0;
      outputTokens += u?.outputTokens ?? 0;
      costMicros += r.cost_micros;
      if (r.cost_source === 'platform') billedMicros += r.cost_micros;
      else if (r.cost_source === 'byok' || r.cost_source === 'byok_price_unknown') referenceMicros += r.cost_micros;
    }
    return { costMicros, billedMicros, referenceMicros, inputTokens, outputTokens };
  });

  void keyHint;
}

void config;
