import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config as c } from './config.ts';
import { requireAccount } from './http-auth.ts';
import { all, get, run, tx } from './db.ts';
import { newId, nowIso } from './ids.ts';
import { availableBalanceMicros } from './runs.ts';
import { ApiError } from './errors.ts';
import { parseBody } from './validate.ts';
const images = { 'Node.js': 'node:22-bookworm', Python: 'python:3.12', Rust: 'rust:1.86', Linux: 'ubuntu:24.04' };
import type { RunRow } from './runs.ts';
const configured = () =>
  ((!!c.daytonaApiKey && c.rentalsEnabled) || c.testRental) &&
  Number.isSafeInteger(c.rentalRate) &&
  c.rentalRate > 0;
const sandboxStates = new Map<string, string>();
async function daytona(suffix: string, method = 'GET', body?: object) {
  if (c.testAdapters) {
    if (!c.testRental) throw Error('Rental disabled');
    const id = suffix.split('/')[1] || newId('mock');
    if (!suffix) sandboxStates.set(id, 'started');
    if (suffix.endsWith('/stop')) sandboxStates.set(id, 'stopped');
    return { id, state: sandboxStates.get(id) ?? 'unknown' };
  }
  const res = await fetch(c.daytonaApiUrl + '/sandbox' + suffix, {
    method,
    signal: AbortSignal.timeout(12000),
    redirect: 'error',
    headers: { authorization: `Bearer ${c.daytonaApiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.status === 404 && method === 'GET') return { state: 'deleted' };
  if (!res.ok) throw Error('Daytona ' + res.status);
  return method === 'POST' && suffix
    ? {}
    : z.object({ state: z.string().optional(), id: z.string().optional() }).parse(await res.json());
}
type Machine = {
  id: string;
  name: string;
  status: string;
  account_id: string;
  created_at: string;
  spec_json: string;
  metadata_json: string | null;
};
export async function runContainerTests(row: RunRow, source: string, tests: string) {
  const m = get<Machine>(
    "SELECT * FROM machines WHERE id=? AND account_id=? AND provider='daytona' AND name='Node.js' AND deleted_at IS NULL AND status='started'",
    row.machine_id,
    row.account_id,
  );
  if (!configured() || !m?.metadata_json || Date.parse(JSON.parse(m.spec_json).expires) <= Date.now())
    throw Error('Контейнер недоступен или срок аренды истёк');
  if (c.testAdapters) throw Error('Тестовый адаптер проверяет только жизненный цикл аренды.');
  const url = c.toolboxUrl + '/' + encodeURIComponent(m.metadata_json) + '/process/execute';
  const execute = async (command: string, cwd?: string) => {
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(c.stepTimeoutMs),
      headers: { authorization: `Bearer ${c.daytonaApiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ command, cwd, timeout: 12 }),
    });
    if (!response.ok) throw Error('Daytona toolbox ' + response.status);
    return z.object({ exitCode: z.number().int(), result: z.string() }).parse(await response.json());
  };
  const dir = '/tmp/' + newId('reading');
  const encoded = (text: string) => Buffer.from(text).toString('base64');
  const setup = await execute(
    `mkdir -m 700 ${dir} && cd ${dir} && echo '${encoded(source)}' | base64 -d > search.mjs && echo '${encoded(tests)}' | base64 -d > search.test.mjs`,
  );
  if (setup.exitCode) throw Error('Контейнер не подтвердил подготовку файлов');
  if (get<{ cancel_requested: number }>('SELECT cancel_requested FROM runs WHERE id=?', row.id)?.cancel_requested)
    throw Error('Остановлено');
  const r = await execute('node --test search.test.mjs', dir);
  return { exitCode: r.exitCode, output: r.result.slice(0, 50000) };
}
async function reconcile(m: Machine, stop = false) {
  const spec = JSON.parse(m.spec_json);
  const url = '/' + encodeURIComponent(m.metadata_json || m.id);
  try {
    if (stop || Date.now() >= Date.parse(spec.expires) || m.status === 'stopping') {
      run("UPDATE machines SET status='stopping' WHERE id=? AND deleted_at IS NULL", m.id);
      await daytona(url + '/stop', 'POST').catch(() => null);
    }
    const { state } = await daytona(url);
    if (!state || (!m.metadata_json && state === 'deleted')) return;
    const now = nowIso();
    if (!['stopped', 'deleted', 'destroyed'].includes(state)) {
      run(
        "UPDATE machines SET status=CASE WHEN status='stopping' THEN status ELSE ? END,last_seen_at=? WHERE id=? AND deleted_at IS NULL",
        state,
        now,
        m.id,
      );
      return;
    }
    tx(() => {
      if (
        !run(
          'UPDATE machines SET status=?,last_seen_at=?,deleted_at=? WHERE id=? AND deleted_at IS NULL',
          state,
          now,
          now,
          m.id,
        ).changes
      )
        return;
      const amount = Math.min(spec.max, Math.ceil((Date.now() - Date.parse(m.created_at)) / 60000) * spec.rate);
      run('UPDATE budget_holds SET released_at=? WHERE reference_id=?', now, m.id);
      run('UPDATE accounts SET balance_micros=balance_micros-? WHERE id=?', amount, m.account_id);
      run(
        `INSERT INTO usage_entries(id,account_id,category,source,description,amount_micros,status,billable,machine_id,occurred_at,created_at) VALUES(?,?,'compute','daytona','Daytona · тестовая оценка по верхней ставке',?,'estimate',1,?,?,?)`,
        newId('use'),
        m.account_id,
        amount,
        m.id,
        now,
        now,
      );
      run(
        `INSERT INTO ledger_entries(id,account_id,kind,amount_micros,balance_after_micros,description,reference_id,created_at) SELECT ?,id,'rental',?,balance_micros,'Daytona · оценка',?,? FROM accounts WHERE id=?`,
        newId('led'),
        -amount,
        m.id,
        now,
        m.account_id,
      );
    });
  } catch {
    run("UPDATE machines SET status='unknown' WHERE id=? AND deleted_at IS NULL AND status!='stopping'", m.id);
  }
}
export function registerRental(app: FastifyInstance) {
  const timer = setInterval(() => {
    if (c.daytonaApiKey || c.testRental)
      for (const m of all<Machine>(
        "SELECT * FROM machines WHERE provider='daytona' AND deleted_at IS NULL AND status!='creating'",
      ))
        void reconcile(m);
  }, 30000);
  app.addHook('onClose', async () => clearInterval(timer));
  run("UPDATE machines SET status='unknown' WHERE provider='daytona' AND status='creating'");
  app.get('/api/rentals', async (req) => ({
    configured: configured() && !!requireAccount(req).is_local,
    test: c.testRental,
    templates: Object.keys(images),
    rate: c.rentalRate,
    idle: Math.max(1, Math.ceil(c.rentalIdleStopSeconds / 60)),
    limit: c.rentalMaxLifetimeMinutes,
    machines: all<Machine>(
      "SELECT * FROM machines WHERE account_id=? AND provider='daytona' ORDER BY created_at DESC",
      requireAccount(req).id,
    ).map((m) => ({ id: m.id, name: m.name, status: m.status, ...JSON.parse(m.spec_json) })),
  }));
  app.post('/api/rentals', async (req) => {
    const a = requireAccount(req);
    if (!configured() || !a.is_local)
      throw new ApiError(
        503,
        'rental_not_configured',
        'Для аренды нужны локальный владелец, ключ Daytona, тариф и ENABLE_RENTALS.',
      );
    const b = parseBody(
      z.object({
        template: z.enum(['Node.js', 'Python', 'Rust', 'Linux']),
        minutes: z.number().int().min(1).max(c.rentalMaxLifetimeMinutes),
        max: z.number().int().positive(),
        confirm: z.literal(true),
      }),
      req.body,
    );
    const max = b.minutes * c.rentalRate,
      id = newId('machine').toLowerCase().replaceAll('_', '-'),
      now = nowIso();
    if (max !== b.max || max > a.spend_limit_micros || max > availableBalanceMicros(a.id))
      throw new ApiError(402, 'limit', 'Проверьте резерв и лимиты.');
    const spec = { max, rate: c.rentalRate, expires: new Date(Date.now() + 60000 * b.minutes).toISOString() };
    tx(() => {
      if (get("SELECT id FROM machines WHERE account_id=? AND deleted_at IS NULL AND provider='daytona'", a.id))
        throw new ApiError(409, 'busy', 'Остановите текущее окружение.');
      run(
        "INSERT INTO budget_holds(id,account_id,kind,reference_id,amount_micros,created_at) VALUES(?,?,'rental',?,?,?)",
        newId('hold'),
        a.id,
        id,
        max,
        now,
      );
      run(
        "INSERT INTO machines(id,account_id,kind,provider,name,status,spec_json,created_at) VALUES(?,?,'container','daytona',?,'creating',?,?)",
        id,
        a.id,
        b.template,
        JSON.stringify(spec),
        now,
      );
    });
    try {
      const data = await daytona('', 'POST', {
        name: id,
        buildInfo: { dockerfileContent: `FROM ${images[b.template]}\n` },
        ttlMinutes: b.minutes,
        autoStopInterval: Math.max(1, Math.ceil(c.rentalIdleStopSeconds / 60)),
        autoDeleteInterval: 0,
      });
      if (!data.id) throw Error();
      run('UPDATE machines SET status=?,metadata_json=? WHERE id=?', data.state || 'starting', data.id, id);
    } catch {
      run("UPDATE machines SET status='unknown' WHERE id=?", id);
    }
    return { id };
  });
  app.post('/api/rentals/:id/stop', async (req) => {
    const m = get<Machine>(
      "SELECT * FROM machines WHERE account_id=? AND provider='daytona' AND id=? AND deleted_at IS NULL",
      requireAccount(req).id,
      (req.params as { id: string }).id,
    );
    if (!m || !(c.daytonaApiKey || c.testRental)) throw new ApiError(404, 'missing', 'Нет окружения или ключа');
    await reconcile(m, true);
    return { ok: true };
  });
}
