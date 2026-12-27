import { defineConfig } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const baseURL = 'http://127.0.0.1:8796';
export default defineConfig({
  testDir: './e2e',
  workers: 1,
  timeout: 60000,
  use: { baseURL, channel: 'chrome', viewport: { width: 1280, height: 800 } },
  webServer: {
    command: 'pnpm start',
    url: baseURL + '/api/health',
    env: {
      TEST_ADAPTERS: '1',
      PORT: '8796',
      PUBLIC_URL: baseURL,
      LOG_LEVEL: 'error',
      DEMO_STEP_MS: '350',
      DATA_DIR: mkdtempSync(join(tmpdir(), 'workspace-e2e-')),
      OPENAI_API_KEY: '',
      OPENROUTER_API_KEY: '',
      ANTHROPIC_API_KEY: '',
      DAYTONA_API_KEY: '',
    },
  },
});
