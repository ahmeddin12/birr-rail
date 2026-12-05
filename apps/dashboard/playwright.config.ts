import { defineConfig, devices } from '@playwright/test';
import { API_DIR, API_URL, CONSOLE_PORT, CONSOLE_URL, apiEnv } from './e2e/smoke-env';

const ci = process.env.CI !== undefined;

/**
 * The Console smoke test: a real browser against the built Console and the built API, on the
 * guarded test database. Build first (pnpm build); the servers start from the build output.
 */
export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.smoke.ts',
  workers: 1,
  retries: 0,
  forbidOnly: ci,
  timeout: 60_000,
  reporter: ci ? [['list'], ['github']] : 'list',
  use: { baseURL: CONSOLE_URL, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'pnpm exec prisma migrate deploy && node dist/main.js',
      cwd: API_DIR,
      url: `${API_URL}/health`,
      env: apiEnv,
      timeout: 120_000,
      reuseExistingServer: false,
    },
    {
      command: `pnpm exec next start --port ${String(CONSOLE_PORT)}`,
      url: `${CONSOLE_URL}/login`,
      env: { BIRRRAIL_API_URL: API_URL },
      timeout: 120_000,
      reuseExistingServer: false,
    },
  ],
});
