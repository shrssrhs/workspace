import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { all, get, tx } from '../db.ts';
import { ApiError } from '../errors.ts';
import { newId, nowIso } from '../ids.ts';
import { requireAuth, type AuthContext } from '../http-auth.ts';
import {
  addRunMessage,
  cancelRun,
  createRun,
  decideApproval,
  getEventsBefore,
  getEventsAfter,
  getRunForAccount,
  getRunSnapshot,
  isTerminalStatus,
  pauseRun,
  projectNameOf,
  resumeRun,
  rowToRun,
  type RunRow,
} from '../runs.ts';
import { parseBody, intParam } from '../validate.ts';
import { applyRunPatchToNewCopy } from '../apply.ts';
import { DEMO_MACHINE_ID, DEMO_MODEL_ID } from '../../../shared/demo.ts';
import { refreshRouter } from '../catalog.ts';

const createRunSchema = z.object({
  projectId: z.string().min(1),
  instruction: z.string().trim().min(10, 'опишите задачу подробнее').max(4000),
  scenario: z.string().max(60).default('demo_reading_list'),
  executor: z.string().max(60).default('builtin-demo'),
  modelId: z.string().max(200).default(DEMO_MODEL_ID),
  consentModelId:z.string().max(200).optional(),
  machineId: z.string().max(200).default(DEMO_MACHINE_ID),
  consentMachineId:z.string().max(200).optional(),
  timeLimitMinutes: z.number().int().min(1).max(120),
  budgetMicros: z.number().int().min(0).max(100_000_000),
  maxSteps: z.number().int().min(5).max(50).default(20),
  origin: z.literal('demo').default('demo'),
  title: z.string().max(140).optional(),
  idempotencyKey: z.string().min(8).max(120).optional(),
});

function sseWrite(raw: import('node:http').ServerResponse, chunk: string): void {
  if (!raw.writableEnded) raw.write(chunk);
}

export async function registerRunRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/runs', async (req) => {
    const auth = requireAuth(req);
    const q = req.query as { filter?: string; limit?: string; projectId?: string };
    const limit = intParam(q.limit, 50, 1, 200);
    const rows = all<RunRow>(
      'SELECT * FROM runs WHERE account_id = ? ORDER BY created_at DESC LIMIT ?',
      auth.account.id,
      limit,
    );
    const runs = rows.map((r) => rowToRun(r, projectNameOf(r)));
    return { runs };
  });

  app.post('/api/runs', async (req, reply) => {
    const auth = requireAuth(req);
    const headerKey = req.headers['idempotency-key'];
    const body = parseBody(createRunSchema, req.body);
    if (body.executor === 'guided') await refreshRouter();
    const idempotencyKey = body.idempotencyKey || (Array.isArray(headerKey) ? headerKey[0] : headerKey);
    if (!idempotencyKey || idempotencyKey.length < 8) {
      throw new ApiError(400, 'idempotency_key_required', 'Нужен Idempotency-Key (не короче 8 символов), чтобы повторная отправка не создала дубль.');
    }
    const { run: created, created: isNew } = createRun(auth.account, { ...body, idempotencyKey });
    const snapshot = getRunSnapshot(auth.account, created.id, { eventsLimit: 500 });
    reply.code(isNew ? 201 : 200);
    return { run: created, created: isNew, snapshot };
  });

  app.get('/api/runs/:id', async (req) => {
    const auth = requireAuth(req);
    const { id } = req.params as { id: string };
    const q = req.query as { eventsLimit?: string };
    const eventsLimit = intParam(q.eventsLimit, 500, 20, 20000);
    return getRunSnapshot(auth.account, id, { eventsLimit });
  });

  app.get('/api/runs/:id/events/page', async (req) => {
    const auth = requireAuth(req);
    const { id } = req.params as { id: string };
    getRunForAccount(id, auth.account.id);
    const q = req.query as { beforeSeq?: string; limit?: string };
    const beforeSeq = intParam(q.beforeSeq, 1, 1, 1_000_000_000);
    const limit = intParam(q.limit, 200, 1, 500);
    const events = getEventsBefore(id, beforeSeq, limit + 1);
    const hasMore = events.length > limit;
    const page = hasMore ? events.slice(events.length - limit) : events;
    return { events: page, hasMore, oldestSeq: page[0]?.seq ?? beforeSeq };
  });

  // SSE: события запуска с курсором. Поддерживает Last-Event-ID и after; при устаревшем курсоре шлёт reset.
  app.get('/api/runs/:id/events', async (req, reply) => {
    const auth = requireAuth(req);
    const { id } = req.params as { id: string };
    getRunForAccount(id, auth.account.id);
    const q = req.query as { after?: string };
    const lastHeader = req.headers['last-event-id'];
    const rawAfter = (Array.isArray(lastHeader) ? lastHeader[0] : lastHeader) ?? q.after ?? '0';
    let after = Number.parseInt(String(rawAfter), 10);
    if (!Number.isFinite(after) || after < 0) after = 0;

    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'private, no-store, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    raw.flushHeaders?.();

    const latestRow = get<{ m: number | null }>('SELECT MAX(seq) AS m FROM run_events WHERE run_id = ?', id);
    const latestAtStart = latestRow?.m ?? 0;
    let cursor = after;
    if (after > latestAtStart) {
      // Курсор устарел (события были сброшены после перезапуска) — просим клиента взять свежий снимок.
      sseWrite(raw, `event: reset\ndata: ${JSON.stringify({ latestSeq: latestAtStart, reason: 'stale_cursor' })}\n\n`);
      cursor = latestAtStart;
    }

    let closed = false;
    let lastWrite = Date.now();
    let idleTicks = 0;
    const cleanup = () => {
      closed = true;
      clearInterval(interval);
    };
    raw.on('close', cleanup);

    const pump = () => {
      if (closed) return;
      try {
        if (!get('SELECT id FROM sessions WHERE id=? AND revoked_at IS NULL AND expires_at>?', auth.session.id, nowIso())) {
          cleanup();
          raw.end();
          return;
        }
        let wrote = false;
        for (;;) {
          const batch = getEventsAfter(id, cursor, 200);
          if (batch.length === 0) break;
          for (const ev of batch) {
            sseWrite(raw, `id: ${ev.seq}\nevent: run-event\ndata: ${JSON.stringify(ev)}\n\n`);
            cursor = ev.seq;
            wrote = true;
          }
          if (batch.length < 200) break;
        }
        if (wrote) {
          lastWrite = Date.now();
          idleTicks = 0;
        }
        const row = get<{ status: string }>('SELECT status FROM runs WHERE id = ?', id);
        if (!row) {
          sseWrite(raw, `event: end\ndata: {"reason":"run_missing"}\n\n`);
          cleanup();
          raw.end();
          return;
        }
        if (isTerminalStatus(row.status)) {
          // Убедиться, что забрали все события, записанные до финализации
          const latest = get<{ m: number | null }>('SELECT MAX(seq) AS m FROM run_events WHERE run_id = ?', id)?.m ?? 0;
          if (cursor >= latest) {
            sseWrite(raw, `event: end\ndata: ${JSON.stringify({ latestSeq: latest, status: row.status })}\n\n`);
            cleanup();
            raw.end();
            return;
          }
        }
        idleTicks++;
        if (Date.now() - lastWrite > 10_000) {
          sseWrite(raw, `: ping\n\n`);
          lastWrite = Date.now();
        }
      } catch (err) {
        cleanup();
        try {
          raw.end();
        } catch {
          // ignore
        }
      }
    };

    const interval = setInterval(pump, 200);
    pump();
    void auth;
  });

  app.post('/api/runs/:id/approvals/:approvalId/decision', async (req) => {
    const auth: AuthContext = requireAuth(req);
    const { id, approvalId } = req.params as { id: string; approvalId: string };
    const headerKey = req.headers['idempotency-key'];
    const body = parseBody(
      z.object({
        decision: z.enum(['allow_once', 'deny']),
        operationHash: z.string().min(8),
        idempotencyKey: z.string().min(8).max(120).optional(),
      }),
      req.body,
    );
    const idempotencyKey = body.idempotencyKey || (Array.isArray(headerKey) ? headerKey[0] : headerKey);
    if (!idempotencyKey) throw new ApiError(400, 'idempotency_key_required', 'Нужен ключ идемпотентности решения.');
    const result = decideApproval(
      auth.account,
      id,
      approvalId,
      { decision: body.decision, operationHash: body.operationHash, idempotencyKey },
      auth.session.id,
    );
    return result;
  });

  app.post('/api/runs/:id/pause', async (req) => {
    const auth = requireAuth(req);
    const { id } = req.params as { id: string };
    return { snapshot: pauseRun(auth.account, id) };
  });

  app.post('/api/runs/:id/resume', async (req) => {
    const auth = requireAuth(req);
    const { id } = req.params as { id: string };
    return { snapshot: resumeRun(auth.account, id) };
  });

  app.post('/api/runs/:id/cancel', async (req) => {
    const auth = requireAuth(req);
    const { id } = req.params as { id: string };
    return { snapshot: cancelRun(auth.account, id) };
  });

  app.post('/api/runs/:id/messages', async (req) => {
    const auth = requireAuth(req);
    const { id } = req.params as { id: string };
    const body = parseBody(z.object({ text: z.string().trim().min(1).max(1000) }), req.body);
    return { snapshot: addRunMessage(auth.account, id, body.text) };
  });

  app.get('/api/runs/:id/artifacts/:artifactId', async (req, reply) => {
    const auth = requireAuth(req);
    const { id, artifactId } = req.params as { id: string; artifactId: string };
    getRunForAccount(id, auth.account.id);
    const art = get<{ kind: string; name: string; content: string; bytes: number }>(
      'SELECT kind, name, content, bytes FROM artifacts WHERE id = ? AND run_id = ?',
      artifactId,
      id,
    );
    if (!art) throw new ApiError(404, 'artifact_not_found', 'Артефакт не найден');
    const filename = art.kind === 'patch' ? art.name : art.kind === 'diff' ? 'changes.diff' : art.kind === 'test_report' ? 'test-report.json' : art.name;
    const type =
      art.kind === 'test_report'
        ? 'application/json; charset=utf-8'
        : 'text/plain; charset=utf-8';
    reply
      .header('Content-Type', type)
      .header('Content-Disposition', `attachment; filename="${filename.replace(/["\\\r\n]/g, '_')}"`)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'no-store');
    return art.content;
  });

  app.post('/api/runs/:id/apply', async (req) => {
    const auth = requireAuth(req);
    const { id } = req.params as { id: string };
    const row = getRunForAccount(id, auth.account.id);
    const result = await applyRunPatchToNewCopy(row);
    return result;
  });
}
