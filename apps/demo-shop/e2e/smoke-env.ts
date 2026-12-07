import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

export const API_DIR = resolve(import.meta.dirname, '../../api');
const API_PORT = 3930;
export const SHOP_PORT = 3931;
export const API_URL = `http://127.0.0.1:${String(API_PORT)}`;
export const SHOP_URL = `http://localhost:${String(SHOP_PORT)}`;

/**
 * The guarded test database, as for the API's e2e tests: from the environment (CI), or read
 * from apps/api/.env. Only that one value is read, so dev settings never leak into the smoke run.
 */
function testDatabaseUrl(): string {
  const envFile = resolve(API_DIR, '.env');
  const url =
    process.env.BIRRRAIL_TEST_DATABASE_URL ??
    (existsSync(envFile)
      ? parseEnv(readFileSync(envFile, 'utf8')).BIRRRAIL_TEST_DATABASE_URL
      : undefined);
  if (url === undefined) {
    throw new Error('BIRRRAIL_TEST_DATABASE_URL is not set (see apps/api/.env.example).');
  }
  if (!new URL(url).pathname.endsWith('_test')) {
    throw new Error('Refusing a smoke database whose name does not end in "_test".');
  }
  return url;
}

const birrRailDatabase = testDatabaseUrl();

/** The shop's own database, on the same server: demo_shop_test, as for its store tests. */
const shopDatabase = Object.assign(new URL(birrRailDatabase), { pathname: '/demo_shop_test' }).href;

/**
 * Everything the API, its worker and the seed command read. Set explicitly, so a developer's
 * .env cannot switch on Chapa or point elsewhere. Private targets are allowed: the shop's
 * webhook endpoint is on localhost.
 */
export const apiEnv: Record<string, string> = {
  NODE_ENV: 'test',
  BIRRRAIL_DATABASE_URL: birrRailDatabase,
  BIRRRAIL_PORT: String(API_PORT),
  BIRRRAIL_LOG_LEVEL: 'warn',
  BIRRRAIL_SANDBOX_WEBHOOK_SECRET: 'smoke-only-sandbox-webhook-secret-0123456789',
  BIRRRAIL_WEBHOOK_SIGNING_KEY: 'smoke-only-webhook-signing-key-0123456789abcdef',
  BIRRRAIL_WEBHOOK_ALLOW_PRIVATE_TARGETS: 'true',
  BIRRRAIL_SANDBOX_CHECKOUT_URL: '',
  BIRRRAIL_SANDBOX_WEBHOOK_URL: '',
  BIRRRAIL_CHAPA_SECRET_KEY: '',
  BIRRRAIL_CHAPA_WEBHOOK_SECRET: '',
};

/** What e2e/start-shop.mjs needs to prepare the shop and start it. */
export const shopStartEnv: Record<string, string> = {
  SMOKE_API_DIR: API_DIR,
  SMOKE_API_ENV: JSON.stringify(apiEnv),
  SMOKE_SHOP_PORT: String(SHOP_PORT),
  BIRRRAIL_API_URL: API_URL,
  DEMO_SHOP_URL: SHOP_URL,
  DEMO_SHOP_DATABASE_URL: shopDatabase,
};
