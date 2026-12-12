import { defineConfig } from 'vitest/config';

// Live contract tests (nightly). Real network, real credentials from the environment; no mocks, no setup file.
// Each file skips itself when its secrets are absent.
export default defineConfig({
  test: {
    name: 'contract',
    environment: 'node',
    include: ['test/contract/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
