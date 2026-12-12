import { defineConfig } from '@playwright/test';

const MOCK_URL = 'http://127.0.0.1:4101';

/**
 * End-to-end suite: headless Chromium against the built app (dist/, started per test by e2e/fixtures.ts with a fresh
 * data folder) and a mock Planning Center + Spotify (test/mocks/server.ts). Run with `npm run e2e` (builds first).
 * One worker: the mock servers are shared, and each test resets them.
 */
export default defineConfig({
  testDir: 'e2e',
  globalTeardown: './e2e/global-teardown.ts',
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    headless: true,
    trace: 'retain-on-failure',
    actionTimeout: 10_000,
    navigationTimeout: 20_000,
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer: {
    command: 'npx tsx test/mocks/server.ts',
    url: `${MOCK_URL}/__control/state`,
    reuseExistingServer: false,
    timeout: 30_000,
    stdout: 'pipe',
  },
});
