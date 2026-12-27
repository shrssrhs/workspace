import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT_DIR = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

const envFile = path.join(ROOT_DIR, '.env');
if (fs.existsSync(envFile)) {
  try {
    process.loadEnvFile(envFile);
  } catch {
    // .env может содержать пустые строки — не считаем это фатальным
  }
}

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function bool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return raw === '1' || raw.toLowerCase() === 'true';
}

const dataDirRaw = process.env.DATA_DIR || './data';
const dataDir = path.isAbsolute(dataDirRaw) ? dataDirRaw : path.resolve(ROOT_DIR, dataDirRaw);

const testAdapters=bool('TEST_ADAPTERS',false)
export const config = {
  testAdapters,
  openrouterOnly: bool('OPENROUTER_ONLY', false),
  rootDir: ROOT_DIR,
  env: process.env.NODE_ENV || 'development',
  isTest: process.env.NODE_ENV === 'test',
  port: num('PORT', 8787),
  host: process.env.HOST || '127.0.0.1',
  publicUrl: (process.env.PUBLIC_URL || 'http://127.0.0.1:8787').replace(/\/$/, ''),
  dataDir,
  dbFile: path.join(dataDir, 'workspace.db'),
  fixturesDir: path.join(dataDir, 'fixtures'),
  runsDir: path.join(dataDir, 'runs'),
  appliedDir: path.join(dataDir, 'applied'),
  webDist: path.join(ROOT_DIR, 'dist'),
  allowLocalAccount: bool('ALLOW_LOCAL_ACCOUNT', true),
  demoStandEnabled: bool('DEMO_STAND_ENABLED', true),
  demoStepMs: Math.max(0, num('DEMO_STEP_MS', 650)),
  encryptionKey: process.env.APP_ENCRYPTION_KEY || '',
  paymentWebhookSecret: process.env.TEST_PAYMENT_WEBHOOK_SECRET || 'test_whsec_local_only',
  paymentAdapter: process.env.PAYMENT_ADAPTER || 'test',
  demoGrantMicros: num('DEMO_GRANT_MICROS', 2_000_000),
  defaultSpendLimitMicros: num('DEFAULT_SPEND_LIMIT_MICROS', 5_000_000),
  sessionTtlDays: 30,
  approvalTtlMs: Math.max(5_000, num('APPROVAL_TTL_MS', 5 * 60_000)),
  stepTimeoutMs: Math.max(2_000, num('STEP_TIMEOUT_MS', 20_000)),
  workerLeaseMs: Math.max(5_000, num('WORKER_LEASE_MS', 20_000)),
  disableWorker: bool('DISABLE_WORKER', false),
  openaiKey: testAdapters?'':process.env.OPENAI_API_KEY || '',
  anthropicKey: testAdapters?'':process.env.ANTHROPIC_API_KEY || '',
  openrouterKey: testAdapters?'':process.env.OPENROUTER_API_KEY || '',
  openaiBaseUrl: (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, ''),
  anthropicBaseUrl: (process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, ''),
  openrouterBaseUrl: (process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/$/, ''),
  lmstudioBaseUrl: (process.env.LMSTUDIO_BASE_URL || 'http://127.0.0.1:1234/v1').replace(/\/$/, ''),
  ollamaBaseUrl: (process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').replace(/\/$/, ''),
  daytonaApiKey: testAdapters?'':process.env.DAYTONA_API_KEY || '',
  daytonaApiUrl: (process.env.DAYTONA_API_URL || 'https://app.daytona.io/api').replace(/\/$/, ''),
  rentalRate: num('DAYTONA_MAX_MICROS_PER_MINUTE',0),
  rentalsEnabled: bool('ENABLE_RENTALS',false),
  testRental:testAdapters&&bool('TEST_RENTAL',false),
  toolboxUrl:(process.env.DAYTONA_TOOLBOX_URL||'https://proxy.app.daytona.io/toolbox').replace(/\/$/,''),
  rentalIdleStopSeconds: num('RENTAL_IDLE_STOP_SECONDS', 900),
  rentalMaxLifetimeMinutes: num('RENTAL_MAX_LIFETIME_MINUTES', 120),
  logLevel: process.env.LOG_LEVEL || 'info',
};

export const PLANS = [
  {
    id: 'free' as const,
    name: 'Free',
    concurrentRuns: 1,
    priceMicros: null as number | null,
    priceNote: 'Цена не утверждена',
  },
  {
    id: 'plus' as const,
    name: 'Plus',
    concurrentRuns: 3,
    priceMicros: null as number | null,
    priceNote: 'Цена не утверждена',
  },
  {
    id: 'pro' as const,
    name: 'Pro',
    concurrentRuns: 10,
    priceMicros: null as number | null,
    priceNote: 'Цена не утверждена',
  },
];

export type PlanId = (typeof PLANS)[number]['id'];

export function planById(id: string) {
  return PLANS.find((p) => p.id === id) ?? PLANS[0];
}
