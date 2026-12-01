// Playwright config for the editing-vertical smoke tests. Starts both demo dev servers
// on dedicated ports. The legacy one-surface/real-adapter specs were deleted with the
// legacy editor lane; the surviving specs drive the tree-lane surfaces.

import { defineConfig, devices } from '@playwright/test';

// The demo ports. Override them to run beside a dev server that holds the defaults. Specs that
// read `metadata` follow the override.
const REACT_PORT = Number.parseInt(process.env.EDITOR_SMOKE_REACT_PORT ?? '5273', 10);
const VUE_PORT = Number.parseInt(process.env.EDITOR_SMOKE_VUE_PORT ?? '5274', 10);

export default defineConfig({
  testDir: '.',
  testMatch: [
    '**/*.smoke.spec.ts',
    '**/*.gate.spec.ts',
    '**/*.interaction.spec.ts',
    '**/*.visual.spec.ts',
    '**/editor-drawings.spec.ts',
  ],
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: {
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    ...devices['Desktop Chrome'],
  },
  metadata: { reactPort: REACT_PORT, vuePort: VUE_PORT },
  webServer: [
    {
      command: `bun run dev -- --port ${REACT_PORT} --strictPort --force`,
      cwd: '../examples/vite',
      url: `http://localhost:${REACT_PORT}/`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      command: `bun run dev -- --port ${VUE_PORT} --strictPort --force`,
      cwd: '../examples/vue',
      url: `http://localhost:${VUE_PORT}/`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
});
