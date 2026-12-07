import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

export const SHOP_TEST_DATABASE = 'demo_shop_test';

/**
 * The shop's test database: on the server Birr Rail's tests use (BIRRRAIL_TEST_DATABASE_URL,
 * from the environment or apps/api/.env), under its own name. Never anything without _test.
 */
export function shopTestDatabaseUrl(database = SHOP_TEST_DATABASE): string {
  let base = process.env.BIRRRAIL_TEST_DATABASE_URL;
  const envFile = resolve(import.meta.dirname, '../../api/.env');
  if ((base === undefined || base === '') && existsSync(envFile)) {
    base = parseEnv(readFileSync(envFile, 'utf8')).BIRRRAIL_TEST_DATABASE_URL;
  }
  if (base === undefined || base === '') {
    throw new Error('Set BIRRRAIL_TEST_DATABASE_URL: the shop tests use the same server.');
  }
  const url = new URL(base);
  url.pathname = `/${database}`;
  return url.href;
}
