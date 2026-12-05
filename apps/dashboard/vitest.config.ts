import { defineConfig } from 'vitest/config';

// Unit tests only. The Playwright smoke test lives in e2e/ and runs against real servers.
export default defineConfig({ test: { include: ['src/**/*.spec.ts'] } });
