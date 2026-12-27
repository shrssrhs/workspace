import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from './config.ts';
import { get, run } from './db.ts';
import { ApiError } from './errors.ts';
import { newId, nowIso, randomToken, sha256 } from './ids.ts';
import { getAccountRow, type AccountRow } from './accounts.ts';

export const SESSION_COOKIE = config.openrouterOnly ? 'ws_router_session' : 'ws_session';
export const LOGGED_OUT_COOKIE = config.openrouterOnly ? 'ws_router_logged_out' : 'ws_logged_out';
export const CSRF_HEADER = 'x-workspace-client';

export interface SessionRow {
  id: string;
  account_id: string;
  token_hash: string;
  created_at: string;
  expires_at: string;
  last_seen_at: string;
  revoked_at: string | null;
  user_agent: string | null;
}

export interface AuthContext {
  account: AccountRow;
  session: SessionRow;
}

const secureCookies = config.publicUrl.startsWith('https://');

export function createSession(accountId: string, req: FastifyRequest, reply: FastifyReply): { token: string; sessionId: string } {
  const token = randomToken(32);
  const sessionId = newId('ses');
  const now = new Date();
  const expires = new Date(now.getTime() + config.sessionTtlDays * 86_400_000);
  run(
    `INSERT INTO sessions (id, account_id, token_hash, created_at, expires_at, last_seen_at, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    sessionId,
    accountId,
    sha256(token),
    now.toISOString(),
    expires.toISOString(),
    now.toISOString(),
    String(req.headers['user-agent'] ?? '').slice(0, 200) || null,
  );
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: secureCookies,
    path: '/',
    maxAge: config.sessionTtlDays * 86_400,
  });
  reply.clearCookie(LOGGED_OUT_COOKIE, { path: '/' });
  return { token, sessionId };
}

export function getAuth(req: FastifyRequest): AuthContext | null {
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) return null;
  const session = get<SessionRow>('SELECT * FROM sessions WHERE token_hash = ?', sha256(token));
  if (!session) return null;
  if (session.revoked_at) return null;
  if (session.expires_at <= nowIso()) return null;
  const account = getAccountRow(session.account_id);
  if (!account) return null;
  // Обновляем last_seen не чаще раза в минуту
  if (Date.now() - Date.parse(session.last_seen_at) > 60_000) {
    run('UPDATE sessions SET last_seen_at = ? WHERE id = ?', nowIso(), session.id);
  }
  return { account, session };
}

export function requireAuth(req: FastifyRequest): AuthContext {
  const auth = getAuth(req);
  if (!auth) throw new ApiError(401, 'unauthorized', 'Требуется вход. Сессия не найдена или истекла.');
  return auth;
}

export function requireAccount(req: FastifyRequest): AccountRow {
  return requireAuth(req).account;
}

export function isLocalRequest(req: FastifyRequest): boolean {
  const host = String(req.headers.host ?? '').split(':')[0]!.toLowerCase();
  const ip = req.ip || req.socket?.remoteAddress || '';
  const hostOk = host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
  const ipOk = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  return hostOk && ipOk;
}

export function isLoggedOutFlag(req: FastifyRequest): boolean {
  return req.cookies?.[LOGGED_OUT_COOKIE] === '1';
}

export function setLoggedOutCookie(reply: FastifyReply): void {
  reply.setCookie(LOGGED_OUT_COOKIE, '1', {
    httpOnly: true,
    sameSite: 'lax',
    secure: secureCookies,
    path: '/',
    maxAge: 365 * 86_400,
  });
}

export function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}

export function allowedOrigin(req: FastifyRequest): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // не-браузерные клиенты; cookie всё равно не отправят cross-site без CORS
  if (config.openrouterOnly || config.env === 'production') return origin === new URL(config.publicUrl).origin;
  const allowed = new Set<string>();
  try {
    allowed.add(new URL(config.publicUrl).origin);
  } catch {
    // ignore
  }
  if (req.headers.host) {
    allowed.add(`http://${req.headers.host}`);
    allowed.add(`https://${req.headers.host}`);
  }
  // Vite dev-сервер (только не production)
  if (config.env !== 'production') {
    allowed.add('http://localhost:5173');
    allowed.add('http://127.0.0.1:5173');
  }
  return allowed.has(origin);
}

// ---- Простой ограничитель частоты (in-memory, на процесс) ----
const buckets = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(key: string, limit: number, windowMs: number): void {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return;
  }
  if (b.count >= limit) {
    throw new ApiError(429, 'rate_limited', 'Слишком много попыток. Подождите немного и повторите.');
  }
  b.count += 1;
}

export function resetRateLimits(): void {
  buckets.clear();
}
