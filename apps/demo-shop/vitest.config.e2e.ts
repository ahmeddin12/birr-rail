import { defineConfig } from 'vitest/config';
import { shopTestDatabaseUrl } from './test/test-database';

// The shop's store against a real database: transactions, locks and unique keys are the point.
export default defineConfig({
  test: {
    include: ['test/**/*.e2e-spec.ts'],
    globalSetup: ['test/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    env: { DEMO_SHOP_TEST_DATABASE_URL: shopTestDatabaseUrl() },
  },
});
