import { defineConfig } from '@playwright/test';
import editBrowserBenchConfig from './edit-browser-bench.config.ts';

const out = 'node_modules/.cache/action-profile';
export default defineConfig({
  ...editBrowserBenchConfig,
  testMatch: '**/action-profile.bench.spec.ts',
  ...(process.env.ACTION_CONTROLLED === '1' && {
    webServer: {
      cwd: '../examples/vite',
      command: `bun run build --outDir ${out} && bun run preview --outDir ${out} --port 5275 --strictPort`,
      url: 'http://localhost:5275/',
      reuseExistingServer: false,
      timeout: 180_000,
    },
  }),
});
