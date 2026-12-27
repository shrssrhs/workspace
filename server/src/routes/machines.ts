import type { FastifyInstance, FastifyRequest } from 'fastify';
import { randomBytes } from 'node:crypto';
import QRCode from 'qrcode';
import { z } from 'zod';
import { all, get, run, tx } from '../db.ts';
import { newId, nowIso, sha256 } from '../ids.ts';
import { rateLimit, requireAccount } from '../http-auth.ts';
import { parseBody } from '../validate.ts';
import { ApiError } from '../errors.ts';
import { registerRental } from '../rental.ts';
import { takeTask, completeTask, disconnect } from '../remote-tests.ts';

const invalid = () => new ApiError(409, 'invalid_pair', 'Код не найден, использован или истёк.');
const idOf = (req: FastifyRequest) => (req.params as { id: string }).id;
function pairing(req: FastifyRequest) {
  const p = get<{ id: string; status: string; name: string; platform: string; expires: string }>(
    'SELECT id,status,claimed_name name,claimed_platform platform,expires_at expires FROM device_pairing WHERE id=? AND account_id=?',
    idOf(req),
    requireAccount(req).id,
  );
  if (!p) throw invalid();
  if (p.expires <= nowIso() && ['pending', 'claimed'].includes(p.status)) p.status = 'expired';
  return p;
}
function device(req: FastifyRequest) {
  const d = get<{ id: string; name: string }>(
    'SELECT id,name FROM devices WHERE token_hash=? AND revoked_at IS NULL',
    sha256(req.headers.authorization?.replace(/^Bearer /, '') ?? ''),
  );
  if (!d) throw new ApiError(401, 'revoked', 'Нет доступа к устройству');
  return d;
}
const number = z.number().nonnegative().nullable();
const report = z.object({
  telemetry: z.object({
    cpuModel: z.string(),
    cpuCount: number,
    cpuPercent: number,
    memoryUsedBytes: number,
    memoryTotalBytes: number,
    diskFreeBytes: number,
    diskTotalBytes: number,
    latencyMs: number,
    gpuName: z.string().nullable(),
    vramUsedBytes: number,
    vramTotalBytes: number,
  }),
  projects: z.array(z.object({ name: z.string(), path: z.string() })).max(50),
  models: z
    .array(
      z.object({
        name: z.string(),
        runtime: z.enum(['lmstudio', 'ollama']),
        sizeBytes: number.optional(),
        quantization: z.string().optional(),
      }),
    )
    .max(500),
});
export async function registerMachineRoutes(app: FastifyInstance) {
  registerRental(app);
  const expire = () =>
    run(
      "UPDATE devices SET status='offline' WHERE status='online' AND last_seen_at<?",
      new Date(Date.now() - 30000).toISOString(),
    );
  const timer = setInterval(expire, 5000);
  app.addHook('onClose', async () => clearInterval(timer));
  app.get('/api/devices', async (req) => {
    expire();
    return all<any>(
      'SELECT id,name,platform,status,last_seen_at lastSeenAt,telemetry_json,projects_json,models_json FROM devices WHERE account_id=? AND revoked_at IS NULL',
      requireAccount(req).id,
    ).map(({ telemetry_json, projects_json, models_json, ...d }) => ({
      ...d,
      telemetry: JSON.parse(telemetry_json),
      projects: JSON.parse(projects_json || '[]'),
      models: JSON.parse(models_json || '[]'),
    }));
  });
  app.post('/api/pairs', async (req) => {
    const a = requireAccount(req),
      code = randomBytes(5).toString('hex').toUpperCase(),
      id = newId('pair'),
      expires = new Date(Date.now() + 180000).toISOString();
    rateLimit('pair:' + a.id, 10, 60000);
    run(
      'INSERT INTO device_pairing(id,account_id,code_hash,expires_at,created_at) VALUES(?,?,?,?,?)',
      id,
      a.id,
      sha256(code),
      expires,
      nowIso(),
    );
    return { id, code, expires, qr: await QRCode.toDataURL(code) };
  });
  app.get('/api/pairs/:id', async (req) => pairing(req));
  app.delete('/api/pairs/:id', async (req) => {
    const p = pairing(req);
    run(
      "UPDATE device_pairing SET status='cancelled',cancelled_at=? WHERE id=? AND status IN ('pending','claimed')",
      nowIso(),
      p.id,
    );
    return { ok: true };
  });
  app.post('/api/device/claim', async (req) => {
    rateLimit('claim:' + req.ip, 12, 60000);
    const b = parseBody(
      z.object({
        code: z.string(),
        name: z.string().trim().min(1).max(60),
        platform: z.string().max(60),
        hash: z.string().regex(/^[a-f0-9]{64}$/),
      }),
      req.body,
    );
    const p = get<{ id: string; account_id: string }>(
      "SELECT id,account_id FROM device_pairing WHERE code_hash=? AND status='pending' AND expires_at>?",
      sha256(b.code.trim().toUpperCase()),
      nowIso(),
    );
    if (!p) throw invalid();
    if (
      get(
        'SELECT id FROM devices WHERE account_id=? AND revoked_at IS NULL AND name=? COLLATE NOCASE',
        p.account_id,
        b.name,
      )
    )
      throw new ApiError(409, 'name_taken', 'Имя занято. Укажите другое имя или отзовите прежнее подключение.');
    run(
      "UPDATE device_pairing SET status='claimed',claimed_name=?,claimed_platform=?,claim_token_hash=?,claimed_at=? WHERE id=?",
      b.name,
      b.platform,
      b.hash,
      nowIso(),
      p.id,
    );
    return { id: p.id };
  });
  app.post('/api/pairs/:id/confirm', async (req) =>
    tx(() => {
      const p = pairing(req),
        a = requireAccount(req);
      if (p.status !== 'claimed') throw invalid();
      if (
        get(
          'SELECT id FROM devices WHERE account_id=? AND revoked_at IS NULL AND name=? COLLATE NOCASE',
          a.id,
          p.name,
        )
      )
        throw new ApiError(409, 'name_taken', 'Имя уже занято');
      const id = newId('dev');
      run(
        "INSERT INTO devices(id,account_id,name,platform,status,token_hash,created_at) SELECT ?,account_id,claimed_name,claimed_platform,'offline',claim_token_hash,? FROM device_pairing WHERE id=?",
        id,
        nowIso(),
        p.id,
      );
      run(
        "UPDATE device_pairing SET status='confirmed',confirmed_at=?,device_id=?,claim_token_hash=NULL WHERE id=?",
        nowIso(),
        id,
        p.id,
      );
      return { id };
    }),
  );
  app.post('/api/device/check', async (req) => device(req));
  app.post('/api/device/report', { bodyLimit: 256000 }, async (req) => {
    const d = device(req),
      b = parseBody(report, req.body);
    run(
      "UPDATE devices SET status='online',telemetry_json=?,projects_json=?,models_json=?,last_seen_at=? WHERE id=?",
      JSON.stringify(b.telemetry),
      JSON.stringify(b.projects),
      JSON.stringify(b.models),
      nowIso(),
      d.id,
    );
    return { ok: true };
  });
  app.post('/api/device/sessions', async (req) =>
    all('SELECT id,status,title FROM runs WHERE machine_id=?', device(req).id),
  );
  app.post('/api/device/next', async (req) => ({ task: takeTask(device(req).id) }));
  app.post('/api/device/result', async (req) => {
    const d = device(req),
      b = parseBody(
        z.object({ id: z.string(), exitCode: z.number().int(), output: z.string().max(50000) }),
        req.body,
      );
    return { accepted: completeTask(d.id, b.id, { exitCode: b.exitCode, output: b.output }) };
  });
  function revoke(id: string) {
    run("UPDATE devices SET status='revoked',revoked_at=? WHERE id=?", nowIso(), id);
    disconnect(id);
    return { ok: true };
  }
  app.post('/api/device/disconnect', async (req) => revoke(device(req).id));
  app.delete('/api/devices/:id', async (req) => {
    if (!get('SELECT id FROM devices WHERE account_id=? AND id=?', requireAccount(req).id, idOf(req)))
      throw invalid();
    return revoke(idOf(req));
  });
}
