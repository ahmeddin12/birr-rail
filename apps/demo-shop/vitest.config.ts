import { defineConfig } from 'vitest/config';

// Unit tests. test/ holds the tests against a real database: pnpm test:e2e.
export default defineConfig({ test: { include: ['src/**/*.spec.ts'] } });
