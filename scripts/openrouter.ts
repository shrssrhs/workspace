import { join } from 'node:path';
import { homedir } from 'node:os';

Object.assign(process.env, {
  HOST: '127.0.0.1',
  PORT: '8788',
  PUBLIC_URL: 'http://127.0.0.1:8788',
  DATA_DIR: join(homedir(), '.workspace', 'openrouter'),
  ALLOW_LOCAL_ACCOUNT: '1',
  OPENROUTER_ONLY: '1',
  OPENROUTER_BASE_URL: 'https://openrouter.ai/api/v1',
  TEST_ADAPTERS: '0',
  ENABLE_RENTALS: '0',
  DAYTONA_API_KEY: '',
  OPENAI_API_KEY: '',
  OPENROUTER_API_KEY: '',
  ANTHROPIC_API_KEY: '',
  LOG_LEVEL: 'warn',
});
await import('../server/src/index.ts');
