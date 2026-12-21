import { defineConfig } from '@playwright/test';
import editBrowserBenchConfig from './edit-browser-bench.config.ts';

const large = process.env.ACTION_LARGE === '1';
const trace = process.env.ACTION_TRACE === '1';
const out = 'node_modules/.cache/action-profile' + (trace ? '-trace' : '');
const config = trace ? '--config ../../e2e/action-profile.vite.ts' : '';
export default defineConfig({
  ...editBrowserBenchConfig,
  testMatch: large
    ? '**/large-input.bench.spec.ts'
    : trace
      ? '**/action-profile*.bench.spec.ts'
      : '**/action-profile.bench.spec.ts',
  ...((large ||
    process.env.ACTION_CONTROLLED === '1' ||
    process.env.ACTION_SELF_TEST === '1' ||
    trace) && {
    webServer: {
      cwd: '../examples/vite',
      command: `bun run build ${config} --outDir ${out} && bun run preview --outDir ${out} --port 5275 --strictPort`,
      url: 'http://localhost:5275/',
      reuseExistingServer: false,
      timeout: 180_000,
    },
  }),
});
