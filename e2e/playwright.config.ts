import { defineConfig } from '@playwright/test';

/**
 * Browser end-to-end tests (Phase 7). They drive the real built app in the installed
 * Google Chrome (no browser download) against a throwaway local database `etco_e2e`.
 *   npm run db:up && npm run build && npm run e2e
 */
export default defineConfig({
  testDir: '.',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  workers: 1,
  reporter: [['list']],
  globalSetup: './global-setup.ts',
  globalTeardown: './global-teardown.ts',
  use: {
    baseURL: 'http://127.0.0.1:8740',
    channel: 'chrome',
    headless: true,
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
    trace: 'retain-on-failure',
  },
});
