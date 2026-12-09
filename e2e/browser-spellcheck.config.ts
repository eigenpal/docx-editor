// Playwright config for browser spellchecking and proofing extensions, in the three browser
// engines. Starts the React demo on its own port.

import { defineConfig, devices } from '@playwright/test';

const PORT = Number.parseInt(process.env.BROWSER_SPELLCHECK_PORT ?? '5273', 10);

export default defineConfig({
  testDir: '.',
  testMatch: ['**/browser-spellcheck.{interaction,harper,languagetool}.spec.ts'],
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: { trace: 'on-first-retry', screenshot: 'only-on-failure' },
  metadata: { port: PORT },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: {
    command: `bun run dev -- --port ${PORT} --strictPort --force`,
    cwd: '../examples/vite',
    url: `http://localhost:${PORT}/`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
