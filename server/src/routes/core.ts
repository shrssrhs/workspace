import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { config, PLANS } from '../config.ts';
import { all, get, parseJson, run, tx } from '../db.ts';
import { ApiError } from '../errors.ts';
import { newId, nowIso } from '../ids.ts';
import { hashPassword, keyHint, verifyPassword } from '../security.ts';
import {
  SESSION_COOKIE,
  clearSessionCookie,
  createSession,
  getAuth,
  isLocalRequest,
  isLoggedOutFlag,
  rateLimit,
  requireAuth,
  setLoggedOutCookie,
  type SessionRow,
} from '../http-auth.ts';
import {
  accountToDTO,
  createAccount,
  ensureLocalAccount,
  getAccountRow,
  type AccountRow,
} from '../accounts.ts';
import { getHome, listNotifications, recordAudit, getRunRow, approvalRowToDTO, rowToRun, projectNameOf, LIVE_RUN_STATUSES, getRunDTO } from '../runs.ts';
import { PROVIDERS } from '../catalog.ts';
import { DEMO, DEMO_MACHINE_ID, DEMO_MODEL_ID, DEMO_STAND_RATE_PER_MINUTE_MICROS } from '../../../shared/demo.ts';
import type { AppConfigDTO, ApprovalDTO, LiveDTO, Locale } from '../../../shared/types.ts';
import { parseBody } from '../validate.ts';

export function providerKeyRows(accountId: string): Map<string, { hint: string; updatedAt: string }> {
  const rows = all<{ provider: string; key_hint: string; updated_at: string }>(
    'SELECT provider, key_hint, updated_at FROM provider_credentials WHERE account_id = ?',
    accountId,
  );
  return new Map(rows.map((r) => [r.provider, { hint: r.key_hint, updatedAt: r.updated_at }]));
}

export function providerServerKey(providerId: string): string {
  if (providerId === 'openai') return config.openaiKey;
  if (providerId === 'anthropic') return config.anthropicKey;
  if (providerId === 'openrouter') return config.openrouterKey;
  return '';
}

export function buildConfigDTO(account: AccountRow | null): AppConfigDTO {
  const keys = account ? providerKeyRows(account.id) : new Map();
  return {
    plans: PLANS,
    demo: {
      enabled: config.demoStandEnabled,
      projectId: null,
      projectName: DEMO.projectName,
      title: DEMO.title,
      instruction: DEMO.instruction,
      modelId: DEMO_MODEL_ID,
      machineId: DEMO_MACHINE_ID,
      ratePerMinuteMicros: DEMO_STAND_RATE_PER_MINUTE_MICROS,
      stepMs: config.demoStepMs,
    },
    providers: PROVIDERS.map((p) => ({
      id: p.id,
      label: p.label,
      configuredOnServer: !!p.serverKey,
      keyConfigured: !!keys.get(p.id) || !!p.serverKey,
      keyHint: keys.get(p.id)?.hint ?? null,
      baseUrlHost: (() => {
        try {
          return new URL(p.baseUrl).host;
        } catch {
          return p.baseUrl;
        }
      })(),
    })),
    payments: { adapter: config.paymentAdapter, testMode: config.paymentAdapter === 'test' },
    rental: {
      provider: 'daytona',
      configured: !!config.daytonaApiKey,
      label: 'Daytona',
      note: config.daytonaApiKey
        ? 'Ключ Daytona задан на сервере. Каталог и цены требуют сверки перед оплатой.'
        : 'Не настроено: добавьте DAYTONA_API_KEY на сервере. Пока доступен только демо-стенд.',
    },
    features: { registration: true, localAccount: config.allowLocalAccount },
    version: '0.1.0',
  };
}

const emailSchema = z.string().trim().toLowerCase().email().max(200);
const passwordSchema = z.string().min(8, 'минимум 8 символов').max(200);

export async function registerCoreRoutes(app: FastifyInstance): Promise<void> {
  // A desktop client explicitly shares one review, never an executable command.
  // The waiting HTTP request owns its lifetime; no project data goes to SQLite.
  type Review = { id:string; title:string; preview:string; action:string; model:string; expires:number };
  const waiting = new Map<string,{review:Review; session:string; finish:(allow:boolean|null)=>void}>();
  app.post('/api/desktop-review',async(req,reply)=>{
    const {account,session}=requireAuth(req);
    if(!account.is_local || !isLocalRequest(req) || req.headers['x-workspace-native']!=='review')
      throw new ApiError(403,'desktop_only','Только на ПК.');
    const input=parseBody(z.object({title:z.string().max(500),preview:z.string().max(24000),action:z.string().max(60),model:z.string().max(200)}).strict(),req.body);
    if(/sk-or-|github_pat_|-----BEGIN .*PRIVATE KEY/i.test(JSON.stringify(input)))
      throw new ApiError(400,'sensitive','Проверьте содержимое.');
    if(waiting.has(account.id))throw new ApiError(409,'pending','Уже есть запрос.');
    const review={...input,id:newId('review'),expires:Date.now()+90_000};
    reply.header('Cache-Control','no-store');
    return new Promise<{allow:boolean|null}>((resolve)=>{
      const finish=(allow:boolean|null)=>{
        if(waiting.get(account.id)?.review.id!==review.id)return;
        waiting.delete(account.id);
        clearTimeout(timer);
        resolve({allow});
      };
      const timer=setTimeout(()=>finish(null),90_000);
      waiting.set(account.id,{review,session:session.id,finish});
      reply.raw.once('close',()=>finish(null));
    });
  });
  app.get('/api/desktop-review',(req,reply)=>{
    const auth=requireAuth(req);
    const pending=waiting.get(auth.account.id);
    return reply.header('Cache-Control','no-store').send({review:pending?.review??null});
  });
  app.post('/api/desktop-review/decision',async(req)=>{
    const {account,session}=requireAuth(req);
    const {id,allow}=parseBody(z.object({id:z.string().max(100),allow:z.boolean()}).strict(),req.body);
    const pending=waiting.get(account.id);
    if(!pending||pending.session===session.id||pending.review.id!==id||pending.review.expires<=Date.now())
      throw new ApiError(409,'expired','Запрос уже закрыт или недоступен.');
    pending.finish(allow);
    return {ok:true};
  });
  app.get('/api/health', async () => ({ ok: true, name: 'workspace', time: nowIso() }));

  app.get('/api/config', async (req) => {
    const auth = getAuth(req);
    const dto = buildConfigDTO(auth?.account ?? null);
    if (auth) {
      const project = get<{ id: string }>(
        "SELECT id FROM projects WHERE account_id = ? AND name = ? LIMIT 1",
        auth.account.id,
        DEMO.projectName,
      );
      dto.demo.projectId = project?.id ?? null;
    }
    return dto;
  });

  // ---- Аутентификация ----
  app.get('/api/auth/me', async (req, reply) => {
    let auth = getAuth(req);
    if (!auth && config.allowLocalAccount && isLocalRequest(req) && !isLoggedOutFlag(req)) {
      const account = ensureLocalAccount();
      const { sessionId } = createSession(account.id, req, reply);
      auth = { account, session: get<SessionRow>('SELECT * FROM sessions WHERE id = ?', sessionId)! };
    }
    if (!auth) return { account: null, sessionId: null, localAvailable: config.allowLocalAccount && isLocalRequest(req) };
    return { account: {...accountToDTO(auth.account),testAdapters:config.testAdapters}, sessionId: auth.session.id, localAvailable: config.allowLocalAccount && isLocalRequest(req) };
  });

  app.post('/api/auth/register', async (req, reply) => {
    rateLimit(`register:${req.ip}`, 10, 10 * 60_000);
    const body = parseBody(
      z.object({
        email: emailSchema,
        name: z.string().trim().min(1, 'укажите имя').max(80),
        password: passwordSchema,
        locale: z.enum(['ru', 'en']).optional(),
      }),
      req.body,
    );
    const account = createAccount({ ...body, locale: body.locale ?? 'ru' });
    createSession(account.id, req, reply);
    recordAudit(account.id, 'user', 'auth.registered', 'account', account.id);
    reply.code(201);
    return { account: accountToDTO(account) };
  });

  app.post('/api/auth/login', async (req, reply) => {
    const body = parseBody(z.object({ email: emailSchema, password: z.string().min(1).max(200) }), req.body);
    rateLimit(`login:${req.ip}:${body.email}`, 10, 5 * 60_000);
    const account = get<AccountRow>('SELECT * FROM accounts WHERE email = ?', body.email);
    if (!account || account.is_local || !verifyPassword(body.password, account.password_hash)) {
      throw new ApiError(401, 'invalid_credentials', 'Неверная почта или пароль.');
    }
    createSession(account.id, req, reply);
    recordAudit(account.id, 'user', 'auth.login', 'account', account.id);
    return { account: accountToDTO(account) };
  });

  app.post('/api/auth/local', async (req, reply) => {
    if (!config.allowLocalAccount) throw new ApiError(403, 'local_disabled', 'Локальный вход отключён настройками сервера.');
    if (!isLocalRequest(req)) throw new ApiError(403, 'local_only', 'Локальный вход доступен только с этого компьютера.');
    const account = ensureLocalAccount();
    createSession(account.id, req, reply);
    recordAudit(account.id, 'user', 'auth.local_login', 'account', account.id);
    return { account: accountToDTO(account) };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const auth = getAuth(req);
    if (auth) {
      run('UPDATE sessions SET revoked_at = ? WHERE id = ?', nowIso(), auth.session.id);
      recordAudit(auth.account.id, 'user', 'auth.logout', 'session', auth.session.id);
    }
    clearSessionCookie(reply);
    setLoggedOutCookie(reply);
    return { ok: true };
  });

  app.post('/api/auth/logout-all', async (req, reply) => {
    const auth = requireAuth(req);
    run('UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL', nowIso(), auth.account.id);
    recordAudit(auth.account.id, 'user', 'auth.logout_all', 'account', auth.account.id);
    clearSessionCookie(reply);
    setLoggedOutCookie(reply);
    return { ok: true };
  });

  // ---- Аккаунт ----
  app.patch('/api/account', async (req) => {
    const auth = requireAuth(req);
    const body = parseBody(
      z.object({
        name: z.string().trim().min(1).max(80).optional(),
        locale: z.enum(['ru', 'en']).optional(),
        notifyEmail: z.boolean().optional(),
        notifyPush: z.boolean().optional(),
      }),
      req.body,
    );
    const sets: string[] = [];
    const params: unknown[] = [];
    if (body.name !== undefined) {
      sets.push('name = ?');
      params.push(body.name);
    }
    if (body.locale !== undefined) {
      sets.push('locale = ?');
      params.push(body.locale);
    }
    if (body.notifyEmail !== undefined) {
      sets.push('notify_email = ?');
      params.push(body.notifyEmail ? 1 : 0);
    }
    if (body.notifyPush !== undefined) {
      sets.push('notify_push = ?');
      params.push(body.notifyPush ? 1 : 0);
    }
    if (sets.length) {
      run(`UPDATE accounts SET ${sets.join(', ')} WHERE id = ?`, ...params, auth.account.id);
      recordAudit(auth.account.id, 'user', 'account.updated', 'account', auth.account.id, { fields: Object.keys(body) });
    }
    return { account: accountToDTO(getAccountRow(auth.account.id)!) };
  });

  app.post('/api/account/password', async (req) => {
    const auth = requireAuth(req);
    const body = parseBody(
      z.object({ currentPassword: z.string().min(1).max(200), newPassword: passwordSchema }),
      req.body,
    );
    if (auth.account.is_local) throw new ApiError(400, 'local_account', 'Локальный аккаунт не использует пароль.');
    if (!verifyPassword(body.currentPassword, auth.account.password_hash)) {
      throw new ApiError(400, 'invalid_password', 'Текущий пароль указан неверно.');
    }
    run('UPDATE accounts SET password_hash = ? WHERE id = ?', hashPassword(body.newPassword), auth.account.id);
    run(
      'UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND id != ? AND revoked_at IS NULL',
      nowIso(),
      auth.account.id,
      auth.session.id,
    );
    recordAudit(auth.account.id, 'user', 'account.password_changed', 'account', auth.account.id);
    return { ok: true };
  });

  app.post('/api/account/delete-data', async (req) => {
    const auth = requireAuth(req);
    const body = parseBody(z.object({ confirm: z.literal('УДАЛИТЬ') }), req.body);
    void body;
    tx(() => {
        const id = auth.account.id;
        if(get("SELECT id FROM runs WHERE account_id=? AND finished_at IS NULL",id) || get("SELECT m.id FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.account_id=? AND m.status='streaming'",id)||get("SELECT id FROM machines WHERE account_id=? AND deleted_at IS NULL",id)) throw new ApiError(409,'busy','Остановите активные задачи, аренду и чаты.');
        run('DELETE FROM chat_attachments WHERE account_id = ?', id);
      run('DELETE FROM conversations WHERE account_id = ?', id);
      run('DELETE FROM budget_holds WHERE account_id = ?', id);
      run('DELETE FROM runs WHERE account_id = ?', id);
      run('DELETE FROM notifications WHERE account_id = ?', id);
      run('DELETE FROM provider_credentials WHERE account_id = ?', id);
      run('DELETE FROM device_tickets WHERE account_id = ?', id);
      run('DELETE FROM device_pairing WHERE account_id = ?', id);
      run('DELETE FROM devices WHERE account_id = ?', id);
      run('DELETE FROM machines WHERE account_id = ? AND kind != ?', id, 'demo');
      run('DELETE FROM usage_entries WHERE account_id = ?', id);
      run('DELETE FROM ledger_entries WHERE account_id = ?', id);
      run('UPDATE accounts SET balance_micros = 0 WHERE id = ?', id);
      recordAudit(id, 'user', 'account.data_deleted', 'account', id);
    });
    return { ok: true };
  });

  app.get('/api/sessions', async (req) => {
    const auth = requireAuth(req);
    const rows = all<SessionRow & { device_name?: string }>(
      'SELECT * FROM sessions WHERE account_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY last_seen_at DESC',
      auth.account.id,
      nowIso(),
    );
    return {
      sessions: rows.map((s) => ({
        id: s.id,
        createdAt: s.created_at,
        lastSeenAt: s.last_seen_at,
        expiresAt: s.expires_at,
        userAgent: s.user_agent,
        current: s.id === auth.session.id,
      })),
    };
  });

  app.delete('/api/sessions/:id', async (req, reply) => {
    const auth = requireAuth(req);
    const { id } = req.params as { id: string };
    const s = get<SessionRow>('SELECT * FROM sessions WHERE id = ? AND account_id = ?', id, auth.account.id);
    if (!s) throw new ApiError(404, 'session_not_found', 'Сессия не найдена');
    run('UPDATE sessions SET revoked_at = ? WHERE id = ?', nowIso(), id);
    recordAudit(auth.account.id, 'user', 'session.revoked', 'session', id);
    if (id === auth.session.id) {
      clearSessionCookie(reply);
      setLoggedOutCookie(reply);
    }
    return { ok: true, current: id === auth.session.id };
  });

  // ---- Home / live / notifications ----
  app.get('/api/home', async (req) => {
    const auth = requireAuth(req);
    const q = req.query as { period?: string };
    const period = q.period === 'today' || q.period === '30d' ? q.period : q.period === '7d' ? '7d' : '7d';
    return getHome(auth.account, period);
  });

  app.get('/api/live', async (req) => {
    const auth = requireAuth(req);
    const rows = all<Parameters<typeof rowToRun>[0]>(
      `SELECT * FROM runs WHERE account_id = ? AND status IN (${LIVE_RUN_STATUSES.map(() => '?').join(',')}) ORDER BY created_at DESC`,
      auth.account.id,
      ...LIVE_RUN_STATUSES,
    );
    const priority = ['awaiting_approval', 'running', 'pausing', 'paused', 'preparing', 'queued', 'cancelling'];
    const runs = rows.map((r) => rowToRun(r, projectNameOf(r))).sort((a, b) => priority.indexOf(a.status) - priority.indexOf(b.status));
    const pending = all<{ id: string; run_id: string; expires_at: string }>(
      "SELECT id, run_id, expires_at FROM approvals WHERE account_id = ? AND status = 'pending' AND expires_at > ?",
      auth.account.id,
      nowIso(),
    );
    const dto: LiveDTO = {
      activeRuns: runs,
      pendingApprovals: pending.map((p) => ({ runId: p.run_id, approvalId: p.id, expiresAt: p.expires_at })),
      serverNow: nowIso(),
    };
    return dto;
  });

  app.get('/api/notifications', async (req) => {
    const auth = requireAuth(req);
    return { notifications: listNotifications(auth.account), unread: listNotifications(auth.account, 100).filter((n) => !n.readAt).length };
  });

  app.post('/api/notifications/:id/read', async (req) => {
    const auth = requireAuth(req);
    const { id } = req.params as { id: string };
    const n = get<{ id: string; run_id: string | null; approval_id: string | null }>(
      'SELECT id, run_id, approval_id FROM notifications WHERE id = ? AND account_id = ?',
      id,
      auth.account.id,
    );
    if (!n) throw new ApiError(404, 'notification_not_found', 'Уведомление не найдено');
    run('UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ?', nowIso(), id);
    // Проверяем, что запуск всё ещё принадлежит пользователю (защита от устаревших ссылок)
    const runOk = n.run_id ? !!get('SELECT id FROM runs WHERE id = ? AND account_id = ?', n.run_id, auth.account.id) : false;
    return { ok: true, runId: runOk ? n.run_id : null, approvalId: runOk ? n.approval_id : null };
  });

  app.post('/api/notifications/read-all', async (req) => {
    const auth = requireAuth(req);
    run('UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE account_id = ?', nowIso(), auth.account.id);
    return { ok: true };
  });
}
