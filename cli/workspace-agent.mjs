import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { spawnSync } from 'node:child_process';
import { regression, fixedSearch, expressions } from '../shared/reading.ts';
function verifyFixture(task) {
  const read = (name) =>
    fs.readFileSync(new URL('../fixtures/reading-list/' + name, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  if (task.expression !== null && !expressions.includes(task.expression)) throw Error('Unknown fixture');
  const source =
    task.expression === null ? read('search.mjs') : fixedSearch.replace('query.trim()', task.expression);
  const tests = read('search.test.mjs').replace(/\s*$/, '\n') + regression;
  if (
    createHash('sha256')
      .update(source + '\n' + tests)
      .digest('hex') !== task.digest
  )
    return { exitCode: 125, output: 'Несовместимая ревизия reading-list' };
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-reading-'));
  try {
    fs.writeFileSync(path.join(cwd, 'search.mjs'), source);
    fs.writeFileSync(path.join(cwd, 'search.test.mjs'), tests);
    const r = spawnSync(process.execPath, ['--test', 'search.test.mjs'], {
      cwd,
      timeout: 10000,
      encoding: 'utf8',
      shell: false,
      env: { SYSTEMROOT: process.env.SYSTEMROOT, NO_COLOR: '1' },
    });
    return { exitCode: r.status ?? 125, output: (r.stdout + r.stderr).slice(0, 50000) };
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}
const file = process.env.WORKSPACE_DEVICE_FILE || path.join(os.homedir(), '.workspace-device.json');
const cmd = process.argv[2];
let state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
async function call(action, body = {}) {
  const r = await fetch(state.url + '/api/device/' + action, {
    redirect: 'error',
    signal: AbortSignal.timeout(6000),
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(action === 'claim' ? {} : { Authorization: 'Bearer ' + state.token }),
    },
    body: JSON.stringify(body),
  });
  const data = await r.json();
  if (!r.ok) throw Object.assign(Error(data.message), { status: r.status });
  return data;
}
async function models() {
  if (process.env.TEST_ADAPTERS === '1') return [];
  const read = async (url) => {
    try {
      return await (await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(1200) })).json();
    } catch {
      return {};
    }
  };
  const [lm, ol] = await Promise.all([
    read('http://127.0.0.1:1234/api/v0/models'),
    read('http://127.0.0.1:11434/api/tags'),
  ]);
  return [
    ...(lm.data || []).map((m) => ({ name: m.id, runtime: 'lmstudio', quantization: m.quantization })),
    ...(ol.models || []).map((m) => ({
      name: m.name,
      runtime: 'ollama',
      sizeBytes: m.size,
      quantization: m.details?.quantization_level,
    })),
  ];
}
const sample = () =>
  os
    .cpus()
    .reduce(
      ([idle, total], c) => [idle + c.times.idle, total + Object.values(c.times).reduce((a, b) => a + b, 0)],
      [0, 0],
    );
async function serve() {
  let [i, n] = sample();
  for (;;) {
    try {
      const start = Date.now();
      await call('check');
      const latencyMs = Date.now() - start,
        disk = fs.statfsSync('.'),
        cpu = os.cpus();
      const list = await models(),
        [j, m] = sample();
      await call('report', {
        projects: state.projects,
        models: list,
        telemetry: {
          latencyMs,
          cpuModel: cpu[0]?.model || '',
          cpuCount: cpu.length,
          cpuPercent: m > n ? Math.max(0, Math.round(100 * (1 - (j - i) / (m - n)))) : null,
          memoryUsedBytes: os.totalmem() - os.freemem(),
          memoryTotalBytes: os.totalmem(),
          diskFreeBytes: disk.bavail * disk.bsize,
          diskTotalBytes: disk.blocks * disk.bsize,
          gpuName: null,
          vramUsedBytes: null,
          vramTotalBytes: null,
        },
      });
      i = j;
      n = m;
      if (state.projects.some((p) => p.name === 'reading-list')) {
        for (let k = 0; k < 6; k++) {
          const { task } = await call('next');
          if (task) await call('result', { id: task.id, ...verifyFixture(task) });
          await delay(1500);
        }
        continue;
      }
    } catch (e) {
      if (e.status === 401) throw e;
      console.error('Offline · повтор через 10 с');
    }
    await delay(10000);
  }
}
async function main() {
  if (cmd === 'models') return console.log(await models());
  if (cmd === 'connect') {
    if (state) return serve();
    const url = new URL(process.env.WORKSPACE_URL || 'http://127.0.0.1:8787');
    if (
      url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))
    )
      throw Error('Нужен HTTPS');
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const code = await rl.question('Код из раздела «Машины»: ');
    const name = process.argv[3] || os.hostname();
    const ok = await rl.question(
      `Передавать ${url.origin} сведения о ПК ${name}, ресурсах и локальных моделях, разрешить тесты встроенной копии reading-list? [yes] `,
    );
    rl.close();
    if (ok !== 'yes') return;
    state = {
      url: url.origin,
      token: randomBytes(32).toString('hex'),
      projects: [{ name: 'reading-list', path: 'fixtures/reading-list' }],
    };
    await call('claim', {
      name,
      platform: os.platform(),
      code,
      hash: createHash('sha256').update(state.token).digest('hex'),
    });
    console.log('Подтвердите в браузере');
    for (let k = 0; k < 90; k++) {
      await delay(2000);
      try {
        await call('check');
      } catch (e) {
        if (e.status === 401) continue;
        throw e;
      }
      fs.writeFileSync(file, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
      console.log('В сети · Ctrl+C для паузы');
      return serve();
    }
    throw Error('Код отменён или истёк');
  }
  if (!state) throw Error('Сначала выполните connect');
  if (cmd === 'projects') return console.log(state.projects);
  if (cmd === 'disconnect') {
    try {
      await call(cmd);
    } catch (e) {
      if (e.status !== 401) throw e;
    }
    fs.unlinkSync(file);
    return;
  }
  if (['check', 'sessions'].includes(cmd)) return console.log(await call(cmd));
  throw Error('connect [имя] | check | projects | sessions | models | disconnect');
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
