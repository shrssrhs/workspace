import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { config, PLANS, planById } from '../config.ts';
import { all, get, parseJson, run, tx } from '../db.ts';
import { ApiError } from '../errors.ts';
import { requireAuth, rateLimit } from '../http-auth.ts';
import { newId, nowIso } from '../ids.ts';
import { hmacHex, timingSafeEqualStr } from '../security.ts';
import { microsToExactUsd, formatMicrosUsd } from '../money.ts';
import { activeReservedMicros, availableBalanceMicros, recordAudit } from '../runs.ts';
import { parseBody, intParam } from '../validate.ts';
import { getAccountRow } from '../accounts.ts';
import type { UsageEntryDTO } from '../../../shared/types.ts';

const CATEGORIES = ['subscription', 'model_platform', 'model_byok', 'compute', 'storage'] as const;
type Category = (typeof CATEGORIES)[number];

interface UsageRow {
  id: string;
  account_id: string;
  run_id: string | null;
  conversation_id: string | null;
  category: Category;
  source: string;
  description: string;
  amount_micros: number;
  status: string;
  billable: number;
  project_id: string | null;
  machine_id: string | null;
  model_id: string | null;
  provider: string | null;
  occurred_at: string;
  created_at: string;
  metadata_json: string | null;
  project_name?: string | null;
}

function startOfUtcDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

function periodRange(period: string): { from: string | null; to: string | null; days: number | null } {
  const now = new Date();
  const today = startOfUtcDay(now);
  if (period === 'today') return { from: today.toISOString(), to: new Date(today.getTime() + 86_400_000).toISOString(), days: 1 };
  if (period === '7d') return { from: new Date(today.getTime() - 6 * 86_400_000).toISOString(), to: new Date(today.getTime() + 86_400_000).toISOString(), days: 7 };
  if (period === '30d') return { from: new Date(today.getTime() - 29 * 86_400_000).toISOString(), to: new Date(today.getTime() + 86_400_000).toISOString(), days: 30 };
  return { from: null, to: null, days: null };
}

function queryUsage(accountId: string, opts: { period?: string; categories?: string[]; limit?: number; offset?: number }): { entries: UsageRow[]; total: number } {
  const { from, to } = periodRange(opts.period ?? '30d');
  const where = ['account_id = ?'];
  const params: unknown[] = [accountId];
  if (from) {
    where.push('occurred_at >= ?');
    params.push(from);
  }
  if (to) {
    where.push('occurred_at < ?');
    params.push(to);
  }
  const cats = (opts.categories ?? []).filter((c): c is Category => (CATEGORIES as readonly string[]).includes(c));
  if (cats.length) {
    where.push(`category IN (${cats.map(() => '?').join(',')})`);
    params.push(...cats);
  }
  const clause = where.join(' AND ');
  const total = get<{ c: number }>(`SELECT COUNT(*) AS c FROM usage_entries WHERE ${clause}`, ...params)!.c;
  const rows = all<UsageRow>(
    `SELECT u.*, p.name AS project_name FROM usage_entries u LEFT JOIN projects p ON p.id = u.project_id
     WHERE ${clause.replace(/account_id/g, 'u.account_id').replace(/occurred_at/g, 'u.occurred_at').replace(/category/g, 'u.category')}
     ORDER BY u.occurred_at DESC, u.id DESC LIMIT ? OFFSET ?`,
    ...params,
    opts.limit ?? 100,
    opts.offset ?? 0,
  );
  return { entries: rows, total };
}

function usageToDTO(r: UsageRow): UsageEntryDTO {
  return {
    id: r.id,
    runId: r.run_id,
    conversationId: r.conversation_id,
    category: r.category,
    source: r.source,
    description: r.description,
    amountMicros: r.amount_micros,
    status: r.status,
    billable: !!r.billable,
    projectId: r.project_id,
    projectName: r.project_name ?? null,
    machineId: r.machine_id,
    modelId: r.model_id,
    provider: r.provider,
    occurredAt: r.occurred_at,
  };
}

function csvEscape(value: unknown): string {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function buildUsageCsv(accountId: string, period: string, categories: string[]): string {
  const { entries } = queryUsage(accountId, { period, categories, limit: 100_000, offset: 0 });
  const header = [
    'id',
    'occurred_at',
    'category',
    'source',
    'description',
    'amount_micros',
    'amount_usd',
    'status',
    'billable',
    'project',
    'machine',
    'model',
    'provider',
    'run_id',
    'conversation_id',
  ];
  const lines = [header.join(',')];
  for (const r of entries) {
    lines.push(
      [
        r.id,
        r.occurred_at,
        r.category,
        r.source,
        r.description,
        r.amount_micros,
        microsToExactUsd(r.amount_micros),
        r.status,
        r.billable ? '1' : '0',
        r.project_name ?? '',
        r.machine_id ?? '',
        r.model_id ?? '',
        r.provider ?? '',
        r.run_id ?? '',
        r.conversation_id ?? '',
      ]
        .map(csvEscape)
        .join(','),
    );
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

interface TestPaymentRow {
  id: string;
  account_id: string;
  kind: 'topup' | 'plan';
  plan: string | null;
  amount_micros: number;
  status: string;
  event_id: string | null;
  created_at: string;
  completed_at: string | null;
}

interface WebhookEvent {
  id: string;
  type: string;
  created?: string;
  data: {
    paymentId: string;
    accountId?: string;
    kind?: string;
    plan?: string | null;
    amountMicros?: number;
  };
}

function verifySignature(rawBody: string, signatureHeader: string | undefined): boolean {
  if (!signatureHeader) return false;
  const sig = signatureHeader.startsWith('sha256=') ? signatureHeader.slice(7) : signatureHeader;
  const expected = hmacHex(config.paymentWebhookSecret, rawBody);
  return timingSafeEqualStr(sig, expected);
}

/** Обработка события тестового платёжного адаптера. Идемпотентно по event.id. */
export function applyTestPaymentEvent(rawBody: string, signature: string | undefined): { ok: true; duplicate: boolean; processed: boolean; eventId: string } {
  if (!verifySignature(rawBody, signature)) {
    throw new ApiError(401, 'invalid_signature', 'Подпись вебхука не совпадает.');
  }
  let event: WebhookEvent;
  try {
    event = JSON.parse(rawBody) as WebhookEvent;
  } catch {
    throw new ApiError(400, 'invalid_json', 'Некорректный JSON вебхука.');
  }
  if (!event || typeof event.id !== 'string' || typeof event.type !== 'string' || !event.data || typeof event.data.paymentId !== 'string') {
    throw new ApiError(400, 'invalid_event', 'Событие должно содержать id, type и data.paymentId.');
  }
  return tx(() => {
    const existing = get<{ event_id: string; processed_at: string | null }>(
      'SELECT event_id, processed_at FROM payment_events WHERE event_id = ?',
      event.id,
    );
    if (existing) {
      return { ok: true as const, duplicate: true, processed: !!existing.processed_at, eventId: event.id };
    }
    const now = nowIso();
    run(
      `INSERT INTO payment_events (id, provider, event_id, type, payload_json, received_at, processed_at)
       VALUES (?, 'test', ?, ?, ?, ?, NULL)`,
      newId('pev'),
      event.id,
      event.type,
      JSON.stringify({ ...event, data: { ...event.data, // не сохраняем ничего секретного: только идентификаторы
      } }),
      now,
    );
    const payment = get<TestPaymentRow>('SELECT * FROM test_payments WHERE id = ?', event.data.paymentId);
    if (!payment) throw new ApiError(404, 'payment_not_found', 'Тестовый платёж не найден.');
    if (event.type !== 'payment.succeeded') {
      run('UPDATE payment_events SET processed_at = ? WHERE event_id = ?', now, event.id);
      return { ok: true as const, duplicate: false, processed: true, eventId: event.id };
    }
    if (payment.status === 'succeeded') {
      run('UPDATE payment_events SET processed_at = ? WHERE event_id = ?', now, event.id);
      return { ok: true as const, duplicate: true, processed: true, eventId: event.id };
    }
    if (payment.status !== 'pending') {
      throw new ApiError(409, 'payment_not_pending', 'Платёж уже не ожидает подтверждения.');
    }
    run("UPDATE test_payments SET status = 'succeeded', event_id = ?, completed_at = ? WHERE id = ?", event.id, now, payment.id);
    if (payment.kind === 'topup') {
      const acc = get<{ balance_micros: number }>('SELECT balance_micros FROM accounts WHERE id = ?', payment.account_id);
      if (!acc) throw new ApiError(404, 'account_not_found', 'Аккаунт не найден.');
      const newBalance = acc.balance_micros + payment.amount_micros;
      run('UPDATE accounts SET balance_micros = ? WHERE id = ?', newBalance, payment.account_id);
      run(
        `INSERT INTO ledger_entries (id, account_id, kind, amount_micros, balance_after_micros, description, reference_id, created_at)
         VALUES (?, ?, 'test_topup', ?, ?, ?, ?, ?)`,
        newId('led'),
        payment.account_id,
        payment.amount_micros,
        newBalance,
        `Тестовое пополнение ${formatMicrosUsd(payment.amount_micros)} (платёжный адаптер test, не реальные деньги)`,
        payment.id,
        now,
      );
      recordAudit(payment.account_id, 'payment_adapter', 'billing.test_topup', 'test_payment', payment.id, { amountMicros: payment.amount_micros });
    } else if (payment.kind === 'plan') {
      const target = planById(payment.plan ?? 'free');
      // Цены тарифов не утверждены: тестовая смена тарифа не списывает деньги.
      run('UPDATE accounts SET plan = ? WHERE id = ?', target.id, payment.account_id);
      const sub = get<{ id: string }>(
        "SELECT id FROM subscriptions WHERE account_id = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1",
        payment.account_id,
      );
      const periodEnd = new Date(Date.now() + 30 * 86_400_000).toISOString();
      if (sub) {
        run(
          "UPDATE subscriptions SET plan = ?, status = 'active', provider = 'test', current_period_end = ?, updated_at = ? WHERE id = ?",
          target.id,
          periodEnd,
          now,
          sub.id,
        );
      } else {
        run(
          `INSERT INTO subscriptions (id, account_id, plan, status, provider, current_period_end, created_at, updated_at)
           VALUES (?, ?, ?, 'active', 'test', ?, ?, ?)`,
          newId('sub'),
          payment.account_id,
          target.id,
          periodEnd,
          now,
          now,
        );
      }
      run(
        `INSERT INTO usage_entries (id, account_id, category, source, description, amount_micros, status, billable, occurred_at, created_at, metadata_json)
         VALUES (?, ?, 'subscription', 'test_adapter', ?, 0, 'confirmed', 0, ?, ?, ?)`,
        newId('use'),
        payment.account_id,
        `Тестовая смена тарифа на ${target.name} (цена не утверждена, списаний нет)`,
        now,
        now,
        JSON.stringify({ plan: target.id, test: true }),
      );
      recordAudit(payment.account_id, 'payment_adapter', 'billing.test_plan_changed', 'test_payment', payment.id, { plan: target.id });
    }
    run('UPDATE payment_events SET processed_at = ? WHERE event_id = ?', now, event.id);
    return { ok: true as const, duplicate: false, processed: true, eventId: event.id };
  });
}

function rawBodyOf(req: FastifyRequest): string {
  const raw = (req as unknown as { rawBody?: string }).rawBody;
  if (typeof raw === 'string') return raw;
  return JSON.stringify(req.body ?? {});
}

export async function registerBillingRoutes(app: FastifyInstance): Promise<void> {
  // ---- Вебхук тестового платёжного адаптера (без cookie/CSRF, только HMAC-подпись) ----
  app.post('/api/webhooks/test-payment', async (req) => {
    if (config.paymentAdapter !== 'test') {
      throw new ApiError(503, 'payment_adapter_disabled', 'Тестовый платёжный адаптер отключён.');
    }
    const sig = req.headers['x-test-signature'];
    return applyTestPaymentEvent(rawBodyOf(req), Array.isArray(sig) ? sig[0] : sig);
  });

  app.get('/api/usage', async (req) => {
    const auth = requireAuth(req);
    const q = req.query as { period?: string; category?: string; limit?: string; offset?: string };
    const period = ['today', '7d', '30d', 'all'].includes(q.period ?? '') ? q.period! : '30d';
    const categories = (q.category ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const limit = intParam(q.limit, 100, 1, 500);
    const offset = intParam(q.offset, 0, 0, 100_000);
    const { entries,total } = queryUsage(auth.account.id, { period, categories, limit, offset });
    const { from, to } = periodRange(period);
    const allRows = all<UsageRow>(
      `SELECT u.*, p.name AS project_name FROM usage_entries u LEFT JOIN projects p ON p.id = u.project_id
       WHERE u.account_id = ? ${from ? 'AND u.occurred_at >= ?' : ''} ${to ? 'AND u.occurred_at < ?' : ''}
       ORDER BY u.occurred_at DESC`,
      auth.account.id,
      ...(from ? [from] : []),
      ...(to ? [to] : []),
    );
    const byCategory: Record<string, { amountMicros: number; referenceMicros: number; count: number }> = {};
    for (const c of CATEGORIES) byCategory[c] = { amountMicros: 0, referenceMicros: 0, count: 0 };
    for (const r of allRows) {
      if(categories.some(c=>CATEGORIES.includes(c as Category))&&!categories.includes(r.category))continue
      const bucket = byCategory[r.category] ?? (byCategory[r.category] = { amountMicros: 0, referenceMicros: 0, count: 0 });
      bucket.count += 1;
      if (r.billable) bucket.amountMicros += r.amount_micros;
      else bucket.referenceMicros += r.amount_micros;
    }
    const totals = {
      billableMicros: Object.values(byCategory).reduce((s, b) => s + b.amountMicros, 0),
      referenceMicros: Object.values(byCategory).reduce((s, b) => s + b.referenceMicros, 0),
      byCategory,
    };
    const acc = getAccountRow(auth.account.id)!;
    return {
      period,
      entries: entries.map(usageToDTO),
      total,
      totals,
      balance: {
        balanceMicros: acc.balance_micros,
        reservedMicros: activeReservedMicros(acc.id),
        availableMicros: availableBalanceMicros(acc.id),
        spendLimitMicros: acc.spend_limit_micros,
      },
      currency: 'USD',
      note: 'Все суммы — в микро-долларах (1 USD = 1 000 000). Пополнения и списания в этой сборке — тестовые деньги, реальные платежи не проводятся.',
    };
  });

  app.get('/api/usage.csv', async (req, reply) => {
    const auth = requireAuth(req);
    const q = req.query as { period?: string; category?: string };
    const period = ['today', '7d', '30d', 'all'].includes(q.period ?? '') ? q.period! : '30d';
    const categories = (q.category ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const csv = buildUsageCsv(auth.account.id, period, categories);
    reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="workspace-usage-${period}.csv"`)
      .header('Cache-Control', 'no-store');
    return csv;
  });

  app.get('/api/billing/ledger', async (req) => {
    const auth = requireAuth(req);
    const rows = all<{ id: string; kind: string; amount_micros: number; balance_after_micros: number; description: string; reference_id: string | null; created_at: string }>(
      'SELECT * FROM ledger_entries WHERE account_id = ? ORDER BY created_at DESC, id DESC LIMIT 100',
      auth.account.id,
    );
    return {
      entries: rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        amountMicros: r.amount_micros,
        balanceAfterMicros: r.balance_after_micros,
        description: r.description,
        referenceId: r.reference_id,
        createdAt: r.created_at,
      })),
    };
  });

  app.get('/api/billing/subscription', async (req) => {
    const auth = requireAuth(req);
    const acc = getAccountRow(auth.account.id)!;
    const plan = planById(acc.plan);
    const active = get<{ plan: string; status: string; provider: string; current_period_end: string | null; created_at: string; updated_at: string }>(
      "SELECT plan, status, provider, current_period_end, created_at, updated_at FROM subscriptions WHERE account_id = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1",
      auth.account.id,
    );
    const activeRuns = get<{ c: number }>(
      "SELECT COUNT(*) AS c FROM runs WHERE account_id = ? AND status IN ('queued','preparing','running','awaiting_approval','pausing','paused','cancelling')",
      auth.account.id,
    )!.c;
    return {
      plan,
      plans: PLANS,
      activeRuns,
      subscription: active
        ? {
            plan: active.plan,
            status: active.status,
            provider: active.provider,
            currentPeriodEnd: active.current_period_end,
            updatedAt: active.updated_at,
            testMode: active.provider === 'test',
          }
        : null,
      note: 'Цены тарифов не утверждены. Смена тарифа в этой сборке доступна только через тестовый платёжный адаптер и не списывает деньги.',
    };
  });

  // ---- Тестовый платёжный адаптер ----
  app.post('/api/billing/test-payments', async (req) => {
    if (config.paymentAdapter !== 'test') throw new ApiError(503, 'test_payments_disabled', 'Тестовый платёжный адаптер отключён.');
    const auth = requireAuth(req);
    rateLimit(`test-pay:${auth.account.id}`, 30, 60_000);
    const body = parseBody(
      z.object({
        kind: z.enum(['topup', 'plan']),
        amountMicros: z.number().int().min(100_000).max(50_000_000).optional(),
        plan: z.enum(['free', 'plus', 'pro']).optional(),
      }),
      req.body,
    );
    if (body.kind === 'topup') {
      const amount = body.amountMicros ?? 1_000_000;
      if (amount > 50_000_000) throw new ApiError(400, 'invalid_amount', 'Тестовое пополнение — не более $50,00.');
      const id = newId('tpay');
      const now = nowIso();
      run(
        `INSERT INTO test_payments (id, account_id, kind, plan, amount_micros, status, created_at) VALUES (?, ?, 'topup', NULL, ?, 'pending', ?)`,
        id,
        auth.account.id,
        amount,
        now,
      );
      return {
        payment: { id, kind: 'topup', amountMicros: amount, status: 'pending', testMode: true },
        note: 'Тестовый платёж создан. Подтвердите его кнопкой «Провести тестовый платёж» — деньги ненастоящие.',
      };
    }
    if (!body.plan) throw new ApiError(400, 'plan_required', 'Укажите тариф для смены.');
    const id = newId('tpay');
    const now = nowIso();
    run(
      `INSERT INTO test_payments (id, account_id, kind, plan, amount_micros, status, created_at) VALUES (?, ?, 'plan', ?, 0, 'pending', ?)`,
      id,
      auth.account.id,
      body.plan,
      now,
    );
    return {
      payment: { id, kind: 'plan', plan: body.plan, amountMicros: 0, status: 'pending', testMode: true },
      note: 'Тестовая смена тарифа: цена не утверждена, списаний нет.',
    };
  });

  app.post('/api/billing/test-payments/:id/simulate', async (req) => {
    if (config.paymentAdapter !== 'test') throw new ApiError(503, 'test_payments_disabled', 'Тестовый платёжный адаптер отключён.');
    const auth = requireAuth(req);
    const { id } = req.params as { id: string };
    const payment = get<TestPaymentRow>('SELECT * FROM test_payments WHERE id = ? AND account_id = ?', id, auth.account.id);
    if (!payment) throw new ApiError(404, 'payment_not_found', 'Тестовый платёж не найден.');
    const event: WebhookEvent = {
      id: newId('evt_test'),
      type: 'payment.succeeded',
      created: nowIso(),
      data: {
        paymentId: payment.id,
        accountId: payment.account_id,
        kind: payment.kind,
        plan: payment.plan,
        amountMicros: payment.amount_micros,
      },
    };
    const raw = JSON.stringify(event);
    const signature = `sha256=${hmacHex(config.paymentWebhookSecret, raw)}`;
    // Проходит тот же путь проверки подписи и идемпотентности, что и HTTP-вебхук.
    const result = applyTestPaymentEvent(raw, signature);
    const again = applyTestPaymentEvent(raw, signature); // повторная доставка того же события
    const acc = getAccountRow(auth.account.id)!;
    return {
      ...result,
      redeliveryDuplicate: again.duplicate,
      testMode: true,
      plan: acc.plan,
      balanceMicros: acc.balance_micros,
      payment: { id: payment.id, kind: payment.kind, status: 'succeeded', amountMicros: payment.amount_micros, plan: payment.plan },
      note: 'Тестовый платёж проведён через адаптер test. Реальные деньги не списывались.',
    };
  });

  app.get('/api/billing/test-payments', async (req) => {
    const auth = requireAuth(req);
    const rows = all<TestPaymentRow>('SELECT * FROM test_payments WHERE account_id = ? ORDER BY created_at DESC LIMIT 20', auth.account.id);
    return { payments: rows.map((p) => ({ id: p.id, kind: p.kind, plan: p.plan, amountMicros: p.amount_micros, status: p.status, createdAt: p.created_at, completedAt: p.completed_at })) };
  });

  app.put('/api/account/spend-limit', async (req) => {
    const auth = requireAuth(req);
    const body = parseBody(z.object({ spendLimitMicros: z.number().int().min(0).max(100_000_000) }), req.body);
    run('UPDATE accounts SET spend_limit_micros = ? WHERE id = ?', body.spendLimitMicros, auth.account.id);
    recordAudit(auth.account.id, 'user', 'account.spend_limit_updated', 'account', auth.account.id, { spendLimitMicros: body.spendLimitMicros });
    return { ok: true, spendLimitMicros: body.spendLimitMicros };
  });
}

export { parseJson };
