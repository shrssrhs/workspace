import { execFileSync, spawn } from 'node:child_process';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import QRCode from 'qrcode';

// Only Tailscale Serve injects identity at this loopback-only boundary.
export function phoneGateway(origin, owner, port = 8788) {
  if (!owner || !origin.startsWith('https://')) throw Error('Missing private identity');
  return createServer((req, res) => {
    const headers = req.headers;
    if (headers['tailscale-user-login'] !== owner ||
        headers.host !== new URL(origin).host ||
        !req.url.startsWith('/') || req.url.startsWith('//') ||
        (headers.origin && headers.origin !== origin) ||
        (!['HEAD', 'GET'].includes(req.method) && headers.origin !== origin)) {
      res.writeHead(403, { 'Cache-Control': 'no-store' }).end('Private workspace');
      return;
    }
    const forward = {};
    for (const key of ['accept', 'content-type', 'cookie', 'user-agent', 'last-event-id', 'x-workspace-client']) {
      if (headers[key]) forward[key] = headers[key];
    }
    if (headers.origin) forward.origin = `http://127.0.0.1:${port}`;
    const upstream = request({
      host: '127.0.0.1', port, path: req.url, method: req.method, headers: forward,
    }, (response) => {
      const out = response.headers;
      delete out.connection;
      delete out['transfer-encoding'];
      if (out['set-cookie']) out['set-cookie'] = out['set-cookie'].map(value => value + '; Secure');
      res.writeHead(response.statusCode, out);
      response.pipe(res);
      response.on('error', () => res.destroy());
    });
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502).end('Start Workspace on the PC.');
      else res.destroy();
    });
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  });
}

async function main() {
  const ts = process.platform === 'win32' ? join(process.env.ProgramFiles, 'Tailscale', 'tailscale.exe') : 'tailscale';
  const info = (...args) => JSON.parse(execFileSync(ts, [...args, '--json'], {encoding:'utf8'}).trim() || '{}');
  const status = info('status');
  const owner = status.User?.[status.Self?.UserID]?.LoginName;
  const domain = status.Self?.DNSName?.replace(/\.$/, '');
  if (status.BackendState !== 'Running' || !owner || !domain || status.Self.Tags?.length)
    throw Error('Sign in to Tailscale on this PC using a personal account.');
  if (info('serve', 'status')?.TCP?.['9443']) throw Error('Tailscale port 9443 is already in use.');
  const config = await fetch('http://127.0.0.1:8788/api/config', {signal:AbortSignal.timeout(2500)})
    .then(r => r.json()).catch(() => null);
  if (config?.providers?.length !== 1 || config.providers[0].id !== 'openrouter')
    throw Error('Start Workspace on the PC first.');
  const origin = `https://${domain}:9443`;
  const server = phoneGateway(origin, owner);
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const target = `http://127.0.0.1:${server.address().port}`;
  console.log('Use the same Tailscale account on your phone. Keep this window open. Ctrl+C to stop.');
  console.log(await QRCode.toString(origin, {type:'terminal', small:true}));
  console.log(origin);
  const proc = spawn(ts, ['serve', '--https=9443', target], {stdio:'inherit'});
  const stop = () => { server.closeAllConnections(); server.close(); };
  proc.once('exit', stop);
  proc.once('error', stop);
  process.once('SIGINT', () => { stop(); proc.kill(); });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exit(1); });
}
