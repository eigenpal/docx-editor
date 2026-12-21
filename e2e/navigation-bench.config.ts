import { defineConfig } from '@playwright/test';
import editBrowserBenchConfig from './edit-browser-bench.config.ts';

const out = 'node_modules/.cache/navigation-bench';
export default defineConfig({
  ...editBrowserBenchConfig,
  testMatch: '**/navigation.bench.spec.ts',
  webServer: {
    cwd: '../examples/vite',
    command: `bun run build --outDir ${out} && bun run preview --outDir ${out} --port 5275 --strictPort`,
    url: 'http://localhost:5275/',
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
