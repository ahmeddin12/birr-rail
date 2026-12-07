import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
import { resolveTestDatabaseUrl } from './test/test-database.js';

// Read before .env is loaded: only an explicit shell override should make e2e runs noisy,
// not the dev log level that .env sets.
const logLevelOverride = process.env.BIRRRAIL_LOG_LEVEL;

const envFile = resolve(import.meta.dirname, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

export default defineConfig({
  test: {
    include: ['test/**/*.e2e-spec.ts'],
    globalSetup: ['test/global-setup.ts'],
    // All e2e files share one real database; running them one at a time keeps them independent.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    env: {
      NODE_ENV: 'test',
      // Quiet by default; run with BIRRRAIL_LOG_LEVEL=debug when a failing test needs the logs.
      BIRRRAIL_LOG_LEVEL: logLevelOverride ?? 'silent',
      // The app under test reads BIRRRAIL_DATABASE_URL; point it at the guarded test database.
      BIRRRAIL_DATABASE_URL: resolveTestDatabaseUrl(process.env),
      // A fixed test-only value, so tests can sign Sandbox webhooks. Never used outside tests.
      BIRRRAIL_SANDBOX_WEBHOOK_SECRET: 'e2e-only-sandbox-webhook-secret-0123456789',
      // Fixed here so a dev .env (another port, own Sandbox URLs) cannot change what tests see.
      BIRRRAIL_PORT: '3000',
      BIRRRAIL_SANDBOX_CHECKOUT_URL: '',
      BIRRRAIL_SANDBOX_WEBHOOK_URL: '',
      BIRRRAIL_WEBHOOK_SIGNING_KEY: 'e2e-only-webhook-signing-key-0123456789abcdef',
      // SSRF protection on, unless a test turns it off explicitly.
      BIRRRAIL_WEBHOOK_ALLOW_PRIVATE_TARGETS: 'false',
      // Chapa stays off in e2e unless a test turns it on explicitly.
      BIRRRAIL_CHAPA_SECRET_KEY: '',
      BIRRRAIL_CHAPA_WEBHOOK_SECRET: '',
      // Tests fire many requests from one address; the rate-limit tests set low limits themselves.
      BIRRRAIL_RATE_LIMIT_PER_IP: '1000000',
      BIRRRAIL_RATE_LIMIT_SIGN_IN_PER_IP: '1000000',
      BIRRRAIL_RATE_LIMIT_PER_MERCHANT: '1000000',
      BIRRRAIL_TRUST_PROXY_HOPS: '0',
      BIRRRAIL_METRICS_TOKEN: '',
      BIRRRAIL_SENTRY_DSN: '',
    },
  },
});
