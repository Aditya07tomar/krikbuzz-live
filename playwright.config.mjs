import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './test',
  testMatch: 'browser.spec.mjs',
  workers: 1,
  use: { serviceWorkers: 'block' }
});
