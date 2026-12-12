import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';

// A serial test run can consume the one-time messages before these cases run.
test('font setup messages track coverage and PDF text loss', () => {
  const run = spawnSync(process.execPath, ['test', './export-font-setup.isolated.ts'], {
    cwd: import.meta.dir,
    encoding: 'utf8',
    timeout: 30_000,
  });
  const log = run.stdout + run.stderr;
  expect(run.status, log).toBe(0);
  expect(log).toContain('3 pass');
}, 35_000);
