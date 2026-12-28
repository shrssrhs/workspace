import os from 'node:os';
import {config} from '../config.ts'
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { all, get, parseJson, run } from '../db.ts';
import { ApiError } from '../errors.ts';
import { requireAuth, rateLimit } from '../http-auth.ts';
import { nowIso } from '../ids.ts';
import { encryptSecret, keyHint } from '../security.ts';
import {
  CATALOG_SOURCE,
  CATALOG_UPDATED_AT,
  CLOUD_MODELS,
  refreshRouter, routerStatus,
  PROVIDERS,
  cloudModelDescriptor,
  discoverLocal,
  providerInfo,
} from '../catalog.ts';
import { validateProviderKey } from '../providers/chat.ts';
import { providerKeyRows, providerServerKey } from './core.ts';
import { recordAudit } from '../runs.ts';
import { parseBody } from '../validate.ts';
import type { DeviceTelemetry, LocalRuntimeStatus, ModelDescriptor } from '../../../shared/types.ts';

export const BUILTIN_CHAT_MODEL_ID = 'builtin:demo-writer';

const BUILTIN_MODEL: ModelDescriptor = {
  id: BUILTIN_CHAT_MODEL_ID,
  provider: 'workspace',
  providerLabel: 'workspace',
  family: 'Демо',
  label: 'Демо-ответчик (не языковая модель)',
  source: 'local',
  available: true,
  availabilityNote: 'Встроенный детерминированный ответчик: без сети и без вызовов LLM',
  builtin: true,
  chatRoutable: true,
  capabilities: { vision: false, tools: false, streaming: true, contextWindow: 8192, maxOutputTokens: 1024 },
  pricing: {
    inputPerMillionMicros: 0,
    outputPerMillionMicros: 0,
    source: 'Встроенный демо-ответчик · без вызовов LLM',
    updatedAt: '2025-06-10',
    note: 'Стоимость $0,00: токены не расходуются',
  },
  description:
    'Помогает проверить интерфейс чата без ключей и оплаты: отвечает по шаблону, честно помечен и не выдаёт себя за языковую модель.',
};

function estimatedFit(sizeBytes: number | null | undefined, totalBytes: number | null | undefined): 'fits' | 'tight' | 'too_large' | 'unknown' {
  if (!sizeBytes || !totalBytes) return 'unknown';
  if (sizeBytes <= totalBytes * 0.7) return 'fits';
  if (sizeBytes <= totalBytes) return 'tight';
  return 'too_large';
}

async function discoverLocalBounded(): Promise<LocalRuntimeStatus[]> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 900);
  try {
    const runtimes = await discoverLocal(ctrl.signal);
    const hostRam = os.totalmem();
    return runtimes.map((rt) => ({
      ...rt,
      label: `${rt.label} · ${config.testAdapters?'тестовый адаптер': 'этот компьютер'}`,
      models: rt.models.map((m) => ({
        ...m,
        chatRoutable: rt.status === 'online',
        local: m.local
          ? {
              ...m.local,
              deviceName: 'Этот компьютер',
              memoryBytes: hostRam,
              estimatedFit: estimatedFit(m.local.sizeBytes, hostRam),
            }
          : m.local,
      })),
    }));
  } finally {
    clearTimeout(timer);
  }
}

function deviceLocalRuntimes(accountId: string): LocalRuntimeStatus[] {
  const devices = all<{
    id: string;
    name: string;
    status: string;
    telemetry_json: string | null;
    models_json: string | null;
    last_seen_at: string | null;
  }>("SELECT id, name, status, telemetry_json, models_json, last_seen_at FROM devices WHERE account_id = ? AND revoked_at IS NULL", accountId);
  const out: LocalRuntimeStatus[] = [];
  for (const d of devices) {
    const telemetry = parseJson<DeviceTelemetry | null>(d.telemetry_json, null);
    const models = parseJson<{ runtime: string; name: string; sizeBytes?: number | null; quantization?: string | null }[]>(d.models_json, []);
    const byRuntime = new Map<string, LocalRuntimeStatus>();
    for (const m of models) {
      const runtime = m.runtime === 'lmstudio' ? 'lmstudio' : m.runtime === 'ollama' ? 'ollama' : null;
      if (!runtime) continue;
      const label = runtime === 'lmstudio' ? 'LM Studio' : 'Ollama';
      let entry = byRuntime.get(runtime);
      if (!entry) {
        const online = d.status === 'online';
        entry = {
          runtime,
          label: `${d.name} · ${label}`,
          status: online ? 'online' : 'offline',
          endpoint: `device://${d.id}/${runtime}`,
          lastCheckedAt: d.last_seen_at ?? nowIso(),
          ...(online ? {} : { error: `ПК не в сети${d.last_seen_at ? ` · последнее подтверждение ${d.last_seen_at}` : ''}` }),
          models: [],
        };
        byRuntime.set(runtime, entry);
      }
      const total = telemetry?.vramTotalBytes ?? telemetry?.memoryTotalBytes ?? null;
      const id = `${runtime}:${m.name}`;
      entry.models.push({
        id,
        provider: runtime,
        providerLabel: label,
        family: 'Локальная модель',
        label: m.name,
        source: 'local',
        available: d.status === 'online',
        availabilityNote:
          d.status === 'online'
            ? `ПК «${d.name}» в сети · модель видна в каталоге`
            : `ПК «${d.name}» не в сети · показано последнее подтверждённое состояние`,
        chatRoutable: false,
        capabilities: { vision: /(llava|vision|vl\b)/i.test(m.name), tools: false, streaming: true, contextWindow: null, maxOutputTokens: null },
        pricing: {
          inputPerMillionMicros: 0,
          outputPerMillionMicros: 0,
          source: `Локальный рантайм на ПК «${d.name}»`,
          updatedAt: (d.last_seen_at ?? nowIso()).slice(0, 10),
          note: 'Собственное оборудование; удалённый чат через подключённый ПК в этой сборке не маршрутизируется',
        },
        description: 'Модель обнаружена утилитой workspace-agent на подключённом ПК.',
        local: {
          runtime,
          quantization: m.quantization ?? undefined,
          sizeBytes: m.sizeBytes ?? null,
          loaded: null,
          deviceId: d.id,
          deviceName: d.name,
          memoryBytes: total,
          estimatedFit: estimatedFit(m.sizeBytes, total),
        },
      });
    }
    out.push(...byRuntime.values());
  }
  return out;
}

export async function registerModelRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/models', async (req) => {
    const auth = requireAuth(req);
    const force = (req.query as { refresh?: string }).refresh === '1';
    if (force) rateLimit(`refresh:${auth.account.id}`, 10, 60_000);
    await refreshRouter(force);
    const account = auth.account;
    const ownKeys = providerKeyRows(account.id);
    const availableBalance = Math.max(0, account.balance_micros);
    const cloud: ModelDescriptor[] = CLOUD_MODELS.map((seed) => {
      const byok = !config.testAdapters&&ownKeys.has(seed.provider);
      const serverKey = !!providerServerKey(seed.provider);
      const balance = !!account.is_local&&serverKey && availableBalance > 0 && seed.pricing.inputPerMillionMicros!==null;
      const dto = cloudModelDescriptor(seed, { keyConfigured: byok, hasBalance: balance });
      const note =
        byok && balance
          ? 'Доступны оба способа: свой ключ или баланс workspace'
          : byok
            ? 'Свои ключи: оплата вашим ключом провайдера (справочная стоимость в расходах)'
            : balance
              ? 'Оплата с баланса workspace (ключ провайдера настроен на сервере)'
              : serverKey
                ? 'Ключ на сервере есть, но баланс workspace пуст — пополните тестовый баланс или добавьте свой ключ'
                : 'Нужен свой ключ провайдера в «Профиль → Подключения» (или ключ и баланс на сервере)';
      return {
        ...dto,
        available: byok || balance,
        availabilityNote: note,
        chatRoutable: byok || balance,
        modes: { byok, balance, serverKeyConfigured: serverKey },
      };
    });

    const local = account.is_local ? await discoverLocalBounded() : [];
    const deviceLocal = deviceLocalRuntimes(account.id);
    const favorites = all<{ model_id: string }>(
      'SELECT model_id FROM model_favorites WHERE account_id = ? ORDER BY created_at DESC',
      account.id,
    ).map((r) => r.model_id);

    return {
      builtin: [{ ...BUILTIN_MODEL, id: BUILTIN_CHAT_MODEL_ID }],
      cloud,
      local,
      deviceLocal,
      favorites,
      updatedAt: new Date().toISOString(),
      catalog: config.openrouterOnly ? { ...routerStatus(), source: 'OpenRouter' } : { updatedAt: CATALOG_UPDATED_AT, source: CATALOG_SOURCE },
      providers: PROVIDERS.map((p) => ({
        id: p.id,
        label: p.label,
        ownKeyConfigured: ownKeys.has(p.id),
        ownKeyHint: ownKeys.get(p.id)?.hint ?? null,
        serverKeyConfigured: !!p.serverKey,
      })),
    };
  });

  app.post('/api/models/favorites', async (req) => {
    const auth = requireAuth(req);
    const body = parseBody(z.object({ modelId: z.string().trim().min(1).max(200) }), req.body);
    run(
      `INSERT INTO model_favorites (account_id, model_id, created_at) VALUES (?, ?, ?)
       ON CONFLICT(account_id, model_id) DO NOTHING`,
      auth.account.id,
      body.modelId,
      nowIso(),
    );
    return { ok: true, favorite: true, modelId: body.modelId };
  });

  app.delete('/api/models/favorites/:modelId', async (req) => {
    const auth = requireAuth(req);
    const { modelId } = req.params as { modelId: string };
    run('DELETE FROM model_favorites WHERE account_id = ? AND model_id = ?', auth.account.id, decodeURIComponent(modelId));
    return { ok: true, favorite: false, modelId: decodeURIComponent(modelId) };
  });

  // ---- Ключи провайдеров: принимаем один раз, проверяем, шифруем, никогда не возвращаем ----
  app.put('/api/providers/:provider/key', async (req) => {
    const auth = requireAuth(req);
    const { provider } = req.params as { provider: string };
    const info = providerInfo(provider);
    if (!info) throw new ApiError(404, 'provider_not_found', 'Неизвестный провайдер');
    rateLimit(`provider-key:${auth.account.id}`, 12, 5 * 60_000);
    const body = parseBody(
      z.object({ apiKey: z.string().trim().min(8, 'ключ слишком короткий').max(400, 'ключ слишком длинный') }),
      req.body,
    );
    if (/\s/.test(body.apiKey)) throw new ApiError(400, 'invalid_key', 'Ключ не должен содержать пробелы или переводы строк.');
    const check = await validateProviderKey(provider, body.apiKey);
    if (!check.ok) {
      recordAudit(auth.account.id, 'user', 'provider.key_rejected', 'provider', provider, { reason: check.message });
      throw new ApiError(422, 'key_validation_failed', check.message);
    }
    const now = nowIso();
    const hint = keyHint(body.apiKey);
    run(
      `INSERT INTO provider_credentials (id, account_id, provider, key_ciphertext, key_hint, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(account_id, provider) DO UPDATE SET
         key_ciphertext = excluded.key_ciphertext, key_hint = excluded.key_hint, updated_at = excluded.updated_at`,
      `pcred_${auth.account.id}_${provider}`,
      auth.account.id,
      provider,
      encryptSecret(body.apiKey),
      hint,
      now,
      now,
    );
    recordAudit(auth.account.id, 'user', 'provider.key_saved', 'provider', provider, { hint });
    return { ok: true, provider, keyHint: hint, keyConfigured: true, validated: true };
  });

  app.delete('/api/providers/:provider/key', async (req) => {
    const auth = requireAuth(req);
    const { provider } = req.params as { provider: string };
    if (!providerInfo(provider)) throw new ApiError(404, 'provider_not_found', 'Неизвестный провайдер');
    run('DELETE FROM provider_credentials WHERE account_id = ? AND provider = ?', auth.account.id, provider);
    recordAudit(auth.account.id, 'user', 'provider.key_removed', 'provider', provider);
    return { ok: true, provider, keyConfigured: false };
  });

  app.get('/api/providers', async (req) => {
    const auth = requireAuth(req);
    const own = providerKeyRows(auth.account.id);
    return {
      providers: PROVIDERS.map((p) => ({
        id: p.id,
        label: p.label,
        ownKeyConfigured: own.has(p.id),
        keyHint: own.get(p.id)?.hint ?? null,
        updatedAt: own.get(p.id)?.updatedAt ?? null,
        serverKeyConfigured: !!p.serverKey,
        baseUrlHost: new URL(p.baseUrl).host,
      })),
    };
  });
}

export function findBuiltinModel(): ModelDescriptor {
  return BUILTIN_MODEL;
}

export { get };
