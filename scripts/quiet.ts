import { join } from 'node:path';
import { tmpdir } from 'node:os';
Object.assign(process.env, {
  TEST_ADAPTERS: '1',
  DATA_DIR: join(tmpdir(), 'opencode', 'workspace-quiet'),
  HOST: '127.0.0.1',
  PORT: '8787',
  PUBLIC_URL: 'http://127.0.0.1:8787',
  LOG_LEVEL: 'warn',
  ENABLE_RENTALS: '0',
  ALLOW_LOCAL_ACCOUNT: '1',
  TEST_RENTAL: '1',
  DAYTONA_MAX_MICROS_PER_MINUTE: '2000',
});
await import('../server/src/index.ts');
