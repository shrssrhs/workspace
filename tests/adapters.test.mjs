import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
const dir = mkdtempSync(join(tmpdir(), 'workspace-fixture-'));
Object.assign(process.env, {
  NODE_ENV: 'test',
  DISABLE_WORKER: '1',
  ALLOW_LOCAL_ACCOUNT: '1',
  TEST_ADAPTERS: '1',
  DATA_DIR: dir,
  DEMO_GRANT_MICROS: '2000000',
  DEMO_STAND_ENABLED: '1',
  PAYMENT_ADAPTER: 'test',
  DEMO_STEP_MS: '0',
});
let attempts = 0;
globalThis.fetch = () => {
  attempts++;
  throw Error('Tests are offline');
};
const { openDb, run, closeDb, get } = await import('../server/src/db.ts');
const { nowIso, sha256, canonicalJson } = await import('../server/src/ids.ts');
const { computeCostMicros, dollarsToMicros } = await import('../server/src/money.ts');
const { buildApp } = await import('../server/src/app.ts');
const { strategy } = await import('../server/src/strategy.ts');
const { remoteTests } = await import('../server/src/remote-tests.ts');
const { config } = await import('../server/src/config.ts');
openDb(':memory:');
const app = await buildApp({ startWorker: false, logger: false });
after(async () => {
  await app.close();
  closeDb();
  rmSync(dir, { recursive: true, force: true });
  assert.equal(attempts, 0);
});
const client = () => {
  let cookie = '';
  return async (path, body, status = 200, method = body === undefined ? 'GET' : 'POST', headers = {}) => {
    const res = await app.inject({
      url: '/api/' + path,
      method,
      headers: { host: 'localhost', cookie, 'x-workspace-client': 'web', ...headers },
      payload: body,
    });
    assert.equal(res.statusCode, status, path + ' ' + res.body.slice(0, 160));
    const token = res.cookies.find((c) => c.name === 'ws_session');
    if (token) cookie = 'ws_session=' + token.value;
    return res.headers['content-type'].includes('ndjson')
      ? res.body
          .trim()
          .split('\n')
          .map((s) => JSON.parse(s))
      : res.headers['content-type'].includes('csv')
        ? res.body
        : res.json();
  };
};
const api = client();
const { account } = await api('auth/me');
const { demo } = await api('config');
test('desktop preview is opt-in, session-bound and single use',async()=>{
  const phone=client();
  await phone('auth/me');
  const payload={model:'fixture',title:'Read',action:'Send',preview:'Example preview'};
  await phone('desktop-review',payload,403);
  const pending=api('desktop-review',payload,200,'POST',{'x-workspace-native':'review'});
  let review;
  for(let i=0;i<20&&!review;i++){
    await new Promise(resolve=>setImmediate(resolve));
    ({review}=await phone('desktop-review'));
  }
  assert.equal(review.preview,payload.preview);
  const decision={id:review.id,allow:false};
  await api('desktop-review/decision',decision,409);
  await phone('desktop-review/decision',decision);
  assert.deepEqual(await pending,{allow:false});
  await phone('desktop-review/decision',{...decision,allow:true},409);
  assert.equal((await phone('desktop-review')).review,null);
});
const task = {
  instruction: demo.instruction,
  projectId: demo.projectId,
  timeLimitMinutes: 20,
  budgetMicros: 1000000,
  idempotencyKey: 'test-key-123',
};
test('money: exact rounding and upper bound', () => {
  assert.equal(dollarsToMicros('1,0000015'), 1000002);
  assert.equal(computeCostMicros(6462, 40000), 4308);
  assert.equal(computeCostMicros(1200000, 40000), 800000);
});
test('isolated model transports · SSE, NDJSON, failed column, branch', async () => {
  const { local } = await api('models');
  const modelIds = local.flatMap((r) => r.models.map((m) => m.id));
  assert.deepEqual(modelIds, ['lmstudio:test-lm', 'ollama:test-ollama']);
  for (const model_id of modelIds)
    assert.equal(await strategy({ model_id, instruction: task.instruction }, 'fixture'), 'query.trim()');
  const { conversation: c } = await api('conversations', {}, 201);
  const path = 'conversations/' + c.id;
  const stream = await api(path + '/messages/stream', {
    modelIds: [...modelIds, 'gpt-4.1-mini'],
    content: 'fixture',
  });
  assert.equal(stream.filter((x) => x.type === 'error').length, 1);
  const done = stream.filter((x) => x.type === 'done');
  assert.equal(done.length, 2);
  assert.ok(done.every((x) => x.message.content.includes('Тестовый адаптер')));
  const branch = await api(path + '/branch', { messageId: done[0].messageId });
  assert.equal(branch.messages.length, 2);
  await api(path, { archived: true }, 200, 'PATCH');
  assert.equal((await api('conversations?archived=1')).conversations[0].id, c.id);
  await api(path, {}, 200, 'DELETE');
  await api(path, undefined, 404);
});
test('OpenRouter catalog preserves aliases, capabilities and exact per-token price units', async () => {
  const {routerModels}=await import('../server/src/catalog.ts');
  const model={id:'~org/some-new-model:free',name:'Example',architecture:{input_modalities:['image','text'],output_modalities:['text']},pricing:{prompt:'0.000000035',completion:'0.0000001405'}};
  const rows=routerModels([model,model,{...model,id:'bad id'},{...model,id:'org/auto',pricing:{prompt:'-1'}},{...model,id:'org/image',architecture:{output_modalities:['image']}}]);
  assert.equal(rows.length,2);
  assert.equal(rows[0].capabilities.vision,true);
  assert.equal(rows[0].pricing.inputPerMillionMicros,35000);
  assert.equal(rows[0].pricing.outputPerMillionMicros,140500);
  assert.equal(rows[1].pricing.inputPerMillionMicros,null);
  const [paid]=routerModels([{...model,pricing:{prompt:'0',completion:'0',request:'0.1'}}]);
  assert.equal(paid.pricing.freeRoute,false);
  assert.equal(paid.pricing.requestMicros,100000);
});
test('native text copy preserves message ancestry, rejects accidental secrets and does not invoke a model', async () => {
  const modelId='openrouter/free';
  const messages=[{user:true,text:'offline question',label:'You'},{user:false,text:'offline answer',label:modelId}];
  const result=await api('conversations/import',{modelId,messages},201);
  assert.equal(result.messages.length,2);
  assert.equal(result.messages[1].parentId,result.messages[0].id);
  assert.equal(result.messages[1].modelId,modelId);
  await api('conversations/import',{modelId,messages:[{...messages[0],text:'sk-or-fixture'}]},400);
});
test('OpenRouter personal key: reject, encrypt, stream, remove and block reuse', async () => {
  const path = 'providers/openrouter/key';
  const apiKey = 'fixture-router-key';
  await api(path, {apiKey:'invalid-key'}, 422, 'PUT');
  const saved = await api(path, {apiKey}, 200, 'PUT');
  assert.equal(saved.validated, true);
  assert.ok(!JSON.stringify(saved).includes(apiKey));
  const credential = get("SELECT key_ciphertext FROM provider_credentials WHERE provider='openrouter'");
  assert.ok(!credential.key_ciphertext.includes(apiKey));
  const modelId = 'openrouter/free';
  const {conversation} = await api('conversations', {modelId}, 201);
  const accidental = 'sk-or-' + randomBytes(16).toString('hex');
  const refused = await api(`conversations/${conversation.id}/messages/stream`, {
    content: accidental, modelIds: [modelId]
  }, 400);
  assert.equal(refused.error, 'possible_api_key');
  assert.equal((await api(`conversations/${conversation.id}`)).messages.length, 0);
  const send = () => api(`conversations/${conversation.id}/messages/stream`, {
    content:'hello', modelIds:[modelId], modes:{[modelId]:'byok'},
  });
  const events = await send();
  assert.ok(!JSON.stringify(events).includes(apiKey));
  const done = events.find(e => e.type === 'done');
  assert.equal(done?.message.content, 'Test transport');
  assert.equal(done.message.costSource, 'byok');
  const noResearch = await api(`conversations/${conversation.id}/messages/stream`,{
    content:'search',research:true,modelIds:[modelId],modes:{[modelId]:'platform'},
  },400);
  assert.equal(noResearch.error,'research_model');
  const search=await api(`conversations/${conversation.id}/messages/stream`,{
    content:'search',research:true,modelIds:[modelId],modes:{[modelId]:'byok'},
  });
  assert.match(search.find(e=>e.type==='done').message.content,/https:\/\/example\.org\/source/);
  await api(path, {}, 200, 'DELETE');
  assert.equal((await send()).find(e => e.type === 'error')?.error.code, 'key_required');
});
test('dedicated OpenRouter app isolates host and origin, excludes credentials from Git', async () => {
  const { gitEnv } = await import('../server/src/fixture.ts');
  assert.ok(!Object.keys(gitEnv).some(k => /TOKEN|SECRET|API_KEY|ENCRYPTION_KEY/.test(k)));
  config.openrouterOnly = true;
  try {
    const host = new URL(config.publicUrl).host;
    const wrongHost = await app.inject({url:'/api/auth/me', headers:{host:'other.invalid'}});
    assert.equal(wrongHost.statusCode, 403);
    assert.equal(wrongHost.cookies.length, 0);
    const wrongOrigin = await app.inject({
      url:'/api/auth/local', method:'POST', payload:{},
      headers:{host, origin:'http://localhost:5173','x-workspace-client':'web'}
    });
    assert.equal(wrongOrigin.statusCode, 403);
    const response = await app.inject({url:'/api/auth/me',headers:{host}});
    assert.equal(response.statusCode, 200);
    assert.match(response.headers['cache-control'], /no-store/);
  } finally { config.openrouterOnly = false; }
});
test('account isolation, origin, reserves, Free, immutable approvals', async () => {
  await api('runs', task, 403, 'POST', { origin: 'https://invalid.example' });
  await api('runs', { ...task, budgetMicros: 5 }, 422);
  const { run: r } = await api('runs', task, 201);
  assert.equal((await api('runs', task)).run.id, r.id);
  assert.equal((await api('usage')).balance.availableMicros, 1200000);
  await api('runs', { ...task, idempotencyKey: 'different' }, 409);
  const second = client();
  await second(
    'auth/register',
    { name: 'fixture', email: 'tester@example.org', password: randomBytes(16).toString('hex') },
    201,
  );
  await second('runs/' + r.id, undefined, 404);
  run("UPDATE runs SET status='awaiting_approval' WHERE id=?", r.id);
  const payload = { argv: ['node', '--test', 'search.test.mjs'], cwd: '.', workspaceRevision: 'fixture' };
  const operationHash = sha256(canonicalJson({ runId: r.id, tool: 'run_tests', ...payload }));
  run(
    "INSERT INTO approvals(id,run_id,account_id,operation_hash,tool,payload_json,expires_at,created_at) VALUES('request',?,?,?,'run_tests',?,?,?)",
    r.id,
    account.id,
    operationHash,
    JSON.stringify(payload),
    new Date(Date.now() + 60000).toISOString(),
    nowIso(),
  );
  const path = `runs/${r.id}/approvals/request/decision`,
    decision = { decision: 'deny', operationHash, idempotencyKey: 'decision-id' };
  assert.equal((await api(path, { ...decision, operationHash: 'wronghash' }, 409)).error, 'operation_changed');
  run("UPDATE approvals SET expires_at='2000-01-01' WHERE id='request'");
  assert.equal((await api(path, decision, 409)).error, 'approval_expired');
  run("UPDATE approvals SET expires_at='2099-01-01' WHERE id='request'");
  assert.equal((await api(path, decision)).duplicate, false);
  assert.equal((await api(path, decision)).duplicate, true);
  await api(path, { ...decision, decision: 'allow_once' }, 409);
  await api('runs/' + r.id + '/apply', {}, 409);
  assert.equal(get('SELECT COUNT(*) n FROM run_operations').n, 0);
});
test('payment signature, repeated delivery, CSV', async () => {
  await api('webhooks/test-payment', {}, 401);
  const { payment } = await api('billing/test-payments', { kind: 'topup', amountMicros: 300000 });
  const path = 'billing/test-payments/' + payment.id + '/simulate';
  assert.equal((await api(path, {})).redeliveryDuplicate, true);
  assert.equal((await api(path, {})).balanceMicros, 2300000);
  const plan = await api('billing/test-payments', { kind: 'plan', plan: 'plus' });
  await api('billing/test-payments/' + plan.payment.id + '/simulate', {});
  assert.match(await api('usage.csv?category=subscription'), /subscription,test_adapter/);
  assert.equal((await api('billing/subscription')).plan.concurrentRuns, 3);
});
test('simulated OpenAI, Anthropic and OpenRouter; separate holds and usage', async () => {
  const { getCloudProvider } = await import('../server/src/providers/chat.ts');
  for (const provider of ['openai', 'anthropic', 'openrouter']) {
    const events = [];
    const req = {
      modelId: provider === 'anthropic' ? 'claude-sonnet-4-20250514' : 'gpt-4.1-mini',
      messages: [{ role: 'user', content: 'fixture' }],
    };
    for await (const event of getCloudProvider(provider).stream(req, new AbortController().signal, {
      apiKey: 'test',
      baseUrl: 'https://fixture.invalid',
    }))
      events.push(event);
    assert.deepEqual(
      events.find((e) => e.type === 'usage'),
      { type: 'usage', inputTokens: 20, outputTokens: 5 },
    );
    assert.equal(events.find((e) => e.type === 'text_delta').delta, 'Test transport');
  }
  config.openaiKey = 'test';
  try {
    const before = (await api('usage')).balance;
    const { conversation } = await api('conversations', {}, 201);
    const events = await api(`conversations/${conversation.id}/messages/stream`, {
      content: 'fixture',
      modelIds: ['gpt-4.1-mini'],
    });
    const hold = events.find((e) => e.type === 'plan').reservedMicros;
    assert.ok(hold > 400000);
    const after = await api('usage?category=model_platform');
    assert.equal(after.balance.reservedMicros, before.reservedMicros);
    assert.equal(after.balance.balanceMicros, before.balanceMicros - 16);
    assert.equal(after.totals.billableMicros, 16);
  } finally {
    config.openaiKey = '';
  }
});
test('synthetic client: claim once, confirmation, revocation; rental off', async () => {
  const p = await api('pairs', {}),
    token = randomBytes(32).toString('hex');
  const body = { code: p.code, name: 'Fixture', platform: 'test', hash: sha256(token) };
  const device = client(),
    auth = { authorization: 'Bearer ' + token };
  await device('device/claim', body);
  await device('device/claim', body, 409);
  await device('device/check', {}, 401, 'POST', auth);
  const d = await api('pairs/' + p.id + '/confirm', {});
  assert.equal((await device('device/check', {}, 200, 'POST', auth)).id, d.id);
  const telemetry = {
    cpuModel: 'test',
    cpuCount: 1,
    cpuPercent: null,
    memoryUsedBytes: null,
    memoryTotalBytes: null,
    diskFreeBytes: null,
    diskTotalBytes: null,
    latencyMs: null,
    gpuName: null,
    vramUsedBytes: null,
    vramTotalBytes: null,
  };
  await device(
    'device/report',
    { telemetry, projects: [{ name: 'reading-list', path: 'fixture' }], models: [] },
    200,
    'POST',
    auth,
  );
  const { run: own } = await api(
    'runs',
    { ...task, machineId: d.id, consentMachineId: d.id, idempotencyKey: 'own-pc-fixture' },
    201,
  );
  assert.equal(own.reservedMicros, 0);
  const pending = remoteTests(get('SELECT * FROM runs WHERE id=?', own.id), 'fixtures/reading-list');
  const { task: job } = await device('device/next', {}, 200, 'POST', auth);
  assert.deepEqual(Object.keys(job).sort(), ['digest', 'expression', 'id']);
  assert.equal((await device('device/next', {}, 200, 'POST', auth)).task, null);
  const result = { id: job.id, output: 'synthetic', exitCode: 1 };
  await device('device/result', result, 200, 'POST', auth);
  assert.equal((await pending).output, 'synthetic');
  assert.equal((await device('device/result', result, 200, 'POST', auth)).accepted, false);
  await api('devices/' + d.id, {}, 200, 'DELETE');
  await device('device/check', {}, 401, 'POST', auth);
  await api('rentals', {}, 503);
});
test('rental test adapter: quote, hold, double start, confirmed stop, reconciliation', async () => {
  config.testRental = true;
  config.rentalRate = 2000;
  const request = { template: 'Node.js', minutes: 20, max: 40000, confirm: true };
  const before = (await api('usage')).balance;
  await api('rentals', { ...request, max: 1 }, 402);
  const { id } = await api('rentals', request);
  assert.equal((await api('usage')).balance.reservedMicros, before.reservedMicros + 40000);
  await api('rentals', request, 409);
  await api('rentals/' + id + '/stop', {});
  assert.equal((await api('rentals')).machines[0].status, 'stopped');
  assert.equal((await api('usage')).balance.reservedMicros, before.reservedMicros);
  await api('rentals/' + id + '/stop', {}, 404);
  assert.equal(get('SELECT COUNT(*) n FROM usage_entries WHERE machine_id=?', id).n, 1);
});
