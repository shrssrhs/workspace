import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import { config } from './config.ts';
import { ApiError, errorBody } from './errors.ts';
import { CSRF_HEADER, allowedOrigin } from './http-auth.ts';
import { Worker } from './worker.ts';
import { registerCoreRoutes } from './routes/core.ts';
import { registerRunRoutes } from './routes/runs.ts';
import { registerModelRoutes } from './routes/models.ts';
import { registerChatRoutes } from './routes/chats.ts';
import { registerMachineRoutes } from './routes/machines.ts';
import { registerBillingRoutes } from './routes/billing.ts';

declare module 'fastify' {
  interface FastifyInstance {
    worker: Worker | null;
  }
}

export interface BuildAppOptions {
  startWorker?: boolean;
  logger?: boolean;
}

export async function buildApp(opts: BuildAppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger ?? (config.isTest ? false : { level: config.logLevel }),
    logController: new Fastify.LogController({ disableRequestLogging: true }),
    bodyLimit: 8 * 1024 * 1024,
    trustProxy: false,
  });

  await app.register(cookie);

  // Сохраняем сырое тело JSON для проверки HMAC вебхуков; парсим сами, без потери точности.
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    const raw = typeof body === 'string' ? body : body.toString('utf8');
    if (req.url.startsWith('/api/webhooks/')) (req as unknown as { rawBody?: string }).rawBody = raw;
    if (raw.trim() === '') {
      done(null, {});
      return;
    }
    try {
      done(null, JSON.parse(raw));
    } catch {
      const err = new ApiError(400, 'invalid_json', 'Тело запроса не является корректным JSON.');
      done(err, undefined);
    }
  });

  app.addHook('onRequest', async (req) => {
    if (config.openrouterOnly && req.headers.host !== new URL(config.publicUrl).host) {
      throw new ApiError(403, 'host_mismatch', 'Используйте локальный адрес Workspace.');
    }
    req.raw.setTimeout?.(0);
    const pathname = req.url.split('?')[0] ?? '/';
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const csrfExempt = pathname.startsWith('/api/webhooks/') || pathname.startsWith('/api/device/');
      if (pathname.startsWith('/api/') && !csrfExempt) {
        if (req.headers[CSRF_HEADER] !== 'web') {
          throw new ApiError(403, 'csrf_failed', 'Запрос отклонён: отсутствует клиентский заголовок workspace.');
        }
        if (!allowedOrigin(req)) {
          throw new ApiError(403, 'origin_mismatch', 'Запрос отклонён: источник не совпадает с адресом приложения.');
        }
        const ct = String(req.headers['content-type'] ?? '');
        const hasBody = Number(req.headers['content-length'] ?? 0) > 0 || !!req.headers['transfer-encoding'];
        if (hasBody && !ct.includes('application/json')) {
          throw new ApiError(415, 'unsupported_media_type', 'Ожидается Content-Type: application/json.');
        }
      }
    }
  });

  app.addHook('onSend', async (req, reply, payload) => {
    if(req.url.startsWith('/api/')) reply.header('Cache-Control','private, no-store');
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (String(reply.getHeader('content-type') ?? '').includes('text/html')) {
      reply.header(
        'Content-Security-Policy',
        "default-src 'self'; object-src 'none'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      );
    }
    return payload;
  });

  app.setErrorHandler((err, req, reply) => {
    const { statusCode, body } = errorBody(err);
    if (statusCode >= 500) {
      req.log.error({ statusCode, method: req.method, route: req.routeOptions.url }, 'request failed');
    }
    if (reply.sent) return;
    reply.code(statusCode).send(body);
  });

  await registerCoreRoutes(app);
  await registerRunRoutes(app);
  await registerModelRoutes(app);
  await registerChatRoutes(app);
  await registerMachineRoutes(app);
  await registerBillingRoutes(app);

  // Статика собранного веб-клиента
  const hasDist = fs.existsSync(path.join(config.webDist, 'index.html'));
  if (hasDist) {
    await app.register(fastifyStatic, {
      root: config.webDist,
      prefix: '/',
      wildcard: true,
      cacheControl: false,
      setHeaders(res, filePath) {
        if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.header('Cache-Control', 'public, max-age=31536000, immutable');
        } else {
          res.header('Cache-Control', 'no-cache');
        }
      },
    });
  }

  app.setNotFoundHandler((req, reply) => {
    const pathname = req.url.split('?')[0] ?? '/';
    if (pathname.startsWith('/api/') || pathname.startsWith('/ws')) {
      reply.code(404).send({ error: 'not_found', message: 'Метод API не найден.' });
      return;
    }
    if (req.method === 'GET' && hasDist) {
      reply.header('Cache-Control', 'no-cache');
      reply.type('text/html; charset=utf-8').send(fs.readFileSync(path.join(config.webDist, 'index.html')));
      return;
    }
    reply
      .code(hasDist ? 404 : 200)
      .type('text/plain; charset=utf-8')
      .send(
        hasDist
          ? 'Не найдено'
          : 'Веб-клиент ещё не собран. Запустите «pnpm dev» (Vite на http://localhost:5173) или «pnpm build», затем «pnpm start». API доступен на этом порту.',
      );
  });

  let worker: Worker | null = null;
  if ((opts.startWorker ?? true) && !config.disableWorker) {
    worker = new Worker();
    worker.start();
  }
  app.decorate('worker', worker);
  app.addHook('onClose', async () => {
    if (worker) await worker.stop();
  });

  return app;
}
