import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

export const API_DIR = resolve(import.meta.dirname, '../../api');
const API_PORT = 3920;
const CONSOLE_PORT = 3921;
export const API_URL = `http://127.0.0.1:${String(API_PORT)}`;
export { CONSOLE_PORT };
/** localhost, not 127.0.0.1: browsers accept the Console's Secure cookie on localhost over http. */
export const CONSOLE_URL = `http://localhost:${String(CONSOLE_PORT)}`;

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

/**
 * Everything the API, and the seed command, read. Set explicitly, so a developer's .env (which
 * the API loads for anything unset) cannot switch on Chapa or point elsewhere.
 */
export const apiEnv: Record<string, string> = {
  NODE_ENV: 'test',
  BIRRRAIL_DATABASE_URL: testDatabaseUrl(),
  BIRRRAIL_PORT: String(API_PORT),
  BIRRRAIL_LOG_LEVEL: 'warn',
  BIRRRAIL_SANDBOX_WEBHOOK_SECRET: 'smoke-only-sandbox-webhook-secret-0123456789',
  BIRRRAIL_WEBHOOK_SIGNING_KEY: 'smoke-only-webhook-signing-key-0123456789abcdef',
  BIRRRAIL_WEBHOOK_ALLOW_PRIVATE_TARGETS: 'false',
  BIRRRAIL_SANDBOX_CHECKOUT_URL: '',
  BIRRRAIL_SANDBOX_WEBHOOK_URL: '',
  BIRRRAIL_CHAPA_SECRET_KEY: '',
  BIRRRAIL_CHAPA_WEBHOOK_SECRET: '',
};
