import { defineConfig, devices } from '@playwright/test';
import { API_DIR, API_URL, SHOP_URL, apiEnv, shopStartEnv } from './e2e/smoke-env';

const ci = process.env.CI !== undefined;

/**
 * The shop's smoke test: a real browser buys from the built shop, pays on the Sandbox checkout of
 * the built API, and the built worker delivers real signed webhooks to the shop. Build first
 * (pnpm build); everything starts from the build output, against guarded test databases.
 */
export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.smoke.ts',
  workers: 1,
  retries: 0,
  forbidOnly: ci,
  timeout: 90_000,
  // Buying is shop → API → Sandbox and back, on cold servers sharing one machine: the default
  // 5 seconds is not enough there, and a step that waits longer is not failing.
  expect: { timeout: 15_000 },
  reporter: ci ? [['list'], ['github']] : 'list',
  use: { baseURL: SHOP_URL, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  // Started in this order: the API migrates the database, the shop's start script seeds it, and
  // the worker starts last, once leftover events from other tests are out of its way.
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
      command: 'node e2e/start-shop.mjs',
      url: SHOP_URL,
      env: shopStartEnv,
      timeout: 120_000,
      reuseExistingServer: false,
    },
    {
      // No URL to wait for: the worker only polls the database.
      command: 'node dist/worker.js',
      cwd: API_DIR,
      env: apiEnv,
      reuseExistingServer: false,
    },
  ],
});
