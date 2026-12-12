import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';

/**
 * Regenerates the screenshots in docs/images. Same mock Planning Center + Spotify as the e2e suite, so nothing
 * real is contacted. Run with `npm run docs:screenshots` (builds first).
 */
export default defineConfig({
  testDir: '.',
  testMatch: 'screenshots.spec.ts',
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 10_000 },
  reporter: 'list',
  use: { headless: true, viewport: { width: 1100, height: 760 }, deviceScaleFactor: 1 },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer: {
    command: 'npx tsx test/mocks/server.ts',
    cwd: fileURLToPath(new URL('../..', import.meta.url)),
    url: 'http://127.0.0.1:4101/__control/state',
    reuseExistingServer: false,
    timeout: 30_000,
    stdout: 'pipe',
  },
});
