import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

// The suite runs this file in a pool worker, and the runner refuses to start there. These tests
// start it on purpose, in temporary projects, so they drop the worker marker.
const env = { ...process.env };
delete env.DOCX_TEST_POOL_WORKER;

test.skipIf(process.platform === 'win32')(
  'workers are marked, and a marked process cannot start a nested pool',
  () => {
    const root = mkdtempSync(join(tmpdir(), 'ci-runner-nested-'));
    try {
      const suiteRoots = ['packages', 'docs', 'examples', 'benchmarks'];
      for (const dir of ['scripts/test', 'bin', 'tmp', ...suiteRoots]) {
        mkdirSync(join(root, dir), { recursive: true });
      }
      // Copy every module beside the runner, so a new runner import needs no change here.
      const source = new URL('.', import.meta.url);
      for (const file of readdirSync(source)) {
        if (!file.endsWith('.mjs') || file.endsWith('.test.mjs')) continue;
        copyFileSync(new URL(file, source), join(root, 'scripts/test', file));
      }
      // `*.node.test.mjs` files run on `node` from PATH. This stand-in records its environment
      // and exits, so the only worker is inert.
      writeFileSync(join(root, 'packages', 'probe.node.test.mjs'), '');
      const record = join(root, 'worker-environment');
      const stub = join(root, 'bin', 'node');
      writeFileSync(
        stub,
        '#!/bin/sh\nprintf "%s|%s" "$DOCX_TEST_POOL_WORKER" "$CALLER_SETTING" > "$WORKER_RECORD"\n'
      );
      chmodSync(stub, 0o755);
      const run = (extra) =>
        spawnSync(process.execPath, [join(root, 'scripts/test/run-parallel.mjs'), '--jobs', '1'], {
          cwd: root,
          encoding: 'utf8',
          timeout: 15000,
          env: {
            ...env,
            PATH: `${join(root, 'bin')}${delimiter}${env.PATH}`,
            TMPDIR: join(root, 'tmp'),
            CALLER_SETTING: 'kept',
            WORKER_RECORD: record,
            ...extra,
          },
        });

      const nested = run({ DOCX_TEST_POOL_WORKER: '1' });
      expect(nested.status).toBe(1);
      expect(nested.stderr).toContain('Refusing to start a test pool inside a test worker');
      expect(nested.stderr).toContain('BUN_OPTIONS');
      expect(nested.stdout).toBe('');
      expect(existsSync(record)).toBe(false);
      expect(existsSync(join(root, 'tmp', 'docx-editor-test-runs'))).toBe(false);

      const outer = run({});
      expect(outer.status).toBe(0);
      expect(outer.stdout).toContain('Running 1 test files');
      expect(readFileSync(record, 'utf8')).toBe('1|kept');
      expect(existsSync(join(root, 'tmp', 'docx-editor-test-runs'))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  35000
);

// Exercise the real CLI in a tiny isolated repository, including Bun's failure
// exit code. No production-suite execution or runner implementation mocks.
test('fail-fast stops dispatch after the first failure; normal mode reports both', () => {
  const root = mkdtempSync(join(tmpdir(), 'ci-runner-test-'));
  try {
    for (const dir of ['scripts/test', 'packages', 'docs', 'examples', 'benchmarks']) {
      mkdirSync(join(root, dir), { recursive: true });
    }
    for (const file of ['run-parallel.mjs', 'shard.mjs', 'output-capture.mjs']) {
      copyFileSync(new URL(file, import.meta.url), join(root, 'scripts/test', file));
    }
    for (const name of ['first', 'second']) {
      writeFileSync(
        join(root, 'packages', `${name}.test.ts`),
        `import { test, expect } from 'bun:test';
         test('${name}', () => expect(1).toBe(2));
         test('following test', () => console.log('SECOND_TEST_EXECUTED'));`
      );
    }
    const run = (...args) =>
      spawnSync(
        process.execPath,
        [join(root, 'scripts/test/run-parallel.mjs'), '--jobs', '1', ...args],
        { encoding: 'utf8', timeout: 15000, env }
      );
    const fast = run('--fail-fast');
    expect(fast.status).toBe(1);
    expect(fast.stdout).toContain('FAIL packages/first.test.ts');
    expect(fast.stdout).not.toContain('FAIL packages/second.test.ts');
    expect(fast.stderr).toContain('Expected: 2');
    expect(fast.stderr).not.toContain('SECOND_TEST_EXECUTED');

    const normal = run();
    expect(normal.status).toBe(1);
    expect(normal.stdout).toContain('FAIL packages/first.test.ts');
    expect(normal.stdout).toContain('FAIL packages/second.test.ts');
    expect(normal.stdout).toContain('SECOND_TEST_EXECUTED');

    const shard = run('--shard', '2/2');
    expect(shard.status).toBe(1);
    expect(shard.stdout).not.toContain('FAIL packages/first.test.ts');
    expect(shard.stdout).toContain('FAIL packages/second.test.ts');

    const excluded = run('--exclude', 'packages/first');
    expect(excluded.status).toBe(1);
    expect(excluded.stdout).toContain('Running 1 test files');
    expect(excluded.stdout).not.toContain('FAIL packages/first.test.ts');
    expect(excluded.stdout).toContain('FAIL packages/second.test.ts');

    // Exclusion comes before shard assignment, so the one remaining file moves to shard 1/2.
    const excludedShard = run('--shard', '1/2', '--exclude', 'packages/first');
    expect(excludedShard.status).toBe(1);
    expect(excludedShard.stdout).toContain('Running 1 test files (shard 1/2)');
    expect(excludedShard.stdout).toContain('FAIL packages/second.test.ts');

    // A balanced shard still runs its files, and --durations-out lists only what this run ran.
    const out = join(root, 'durations-out.json');
    const balanced = run('--balance', '--exclude', 'packages/first', '--durations-out', out);
    expect(balanced.stdout).toContain('FAIL packages/second.test.ts');
    expect(Object.keys(JSON.parse(readFileSync(out, 'utf8')))).toEqual(['packages/second.test.ts']);

    // --retry-failed: a file that fails only on its first run passes and is reported as FLAKY;
    // a file that fails every time still fails.
    const marker = join(root, 'flaky-ran-once');
    writeFileSync(
      join(root, 'packages', 'flaky.test.ts'),
      `import { test, expect } from 'bun:test';
       import { existsSync, writeFileSync } from 'node:fs';
       test('fails only on the first run', () => {
         const first = !existsSync(${JSON.stringify(marker)});
         writeFileSync(${JSON.stringify(marker)}, '');
         expect(first).toBe(false);
       });`
    );
    const retried = run(
      '--retry-failed',
      '--exclude',
      'packages/first',
      '--exclude',
      'packages/second'
    );
    expect(retried.status).toBe(0);
    expect(retried.stdout).toContain('FLAKY packages/flaky.test.ts');
    const stillFailing = run('--retry-failed', '--exclude', 'packages/flaky');
    expect(stillFailing.status).toBe(1);
    expect(stillFailing.stdout).toContain('FAIL packages/first.test.ts');
    rmSync(join(root, 'packages', 'flaky.test.ts'));

    // --only runs just the listed files, never forwarding the paths to `bun test`.
    const list = join(root, 'only.txt');
    writeFileSync(list, 'packages/second.test.ts\n');
    const onlyRun = run('--only', list);
    expect(onlyRun.stdout).toContain('Running 1 test files');
    expect(onlyRun.stdout).toContain('FAIL packages/second.test.ts');
    expect(onlyRun.stdout).not.toContain('FAIL packages/first.test.ts');

    // A file that floods its output without end is stopped and fails with the start and end of
    // its output; the runner survives and still runs and reports the other files.
    writeFileSync(
      join(root, 'packages', 'flood.test.ts'),
      `import { test } from 'bun:test';
       test('floods stderr', () => {
         console.error('FLOOD_START');
         const line = 'x'.repeat(1023);
         for (;;) console.error(line);
       });`
    );
    // To a file: on macOS a pipe is asynchronous, and the runner's exit cuts a long report.
    const floodOut = join(root, 'flood-out.txt');
    const floodFd = openSync(floodOut, 'w');
    const flooded = spawnSync(
      process.execPath,
      [join(root, 'scripts/test/run-parallel.mjs'), '--jobs', '1', '--exclude', 'packages/first'],
      { stdio: ['ignore', floodFd, floodFd], timeout: 15000, env }
    );
    closeSync(floodFd);
    const floodReport = readFileSync(floodOut, 'utf8');
    expect(flooded.status).toBe(1);
    expect(floodReport).toContain('FAIL packages/flood.test.ts');
    expect(floodReport).toContain('FAIL packages/second.test.ts');
    expect(floodReport).toContain('FLOOD_START');
    expect(floodReport).toContain('bytes of output omitted');
    expect(floodReport).toContain('more than the 67108864-byte limit, and was stopped');
    expect(floodReport.length).toBeLessThan(8 * 1024 * 1024);
    rmSync(join(root, 'packages', 'flood.test.ts'));

    // A file that runs past the notice threshold prints its path once while it still runs, so a
    // job cancelled at its time limit names the file that used the time.
    writeFileSync(
      join(root, 'packages', 'slow.test.ts'),
      `import { test } from 'bun:test';
       test('sleeps', async () => { await Bun.sleep(1500); });`
    );
    writeFileSync(join(root, 'slow.txt'), 'packages/slow.test.ts\n');
    const slow = spawnSync(
      process.execPath,
      [
        join(root, 'scripts/test/run-parallel.mjs'),
        '--jobs',
        '1',
        '--only',
        join(root, 'slow.txt'),
      ],
      {
        encoding: 'utf8',
        timeout: 15000,
        env: { ...env, DOCX_TEST_SLOW_FILE_NOTICE_MS: '300' },
      }
    );
    expect(slow.status).toBe(0);
    expect(
      slow.stdout.match(/SLOW packages\/slow\.test\.ts still running after \d+s/g)
    ).toHaveLength(1);
    rmSync(join(root, 'packages', 'slow.test.ts'));

    const emptyExclude = run('--exclude=');
    expect(emptyExclude.status).toBe(1);
    expect(emptyExclude.stderr).toContain('non-empty path prefix');

    const invalid = run('--shard', '0/2');
    expect(invalid.status).toBe(1);
    expect(invalid.stderr).toContain('Invalid shard');
    expect(invalid.stdout).not.toContain('FAIL');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

// A failing test can leave a child holding stdout open; another active worker
// can also have spawned a compiler/server. Neither may outlive fail-fast.
test.skipIf(process.platform === 'win32')(
  'fail-fast kills worker descendants and closes inherited pipes',
  async () => {
    const { existsSync, readFileSync } = await import('node:fs');
    const { setTimeout: sleep } = await import('node:timers/promises');
    const root = mkdtempSync(join(tmpdir(), 'ci-runner-process-tree-'));
    const pids = [];
    try {
      for (const dir of ['scripts/test', 'packages', 'docs', 'examples', 'benchmarks']) {
        mkdirSync(join(root, dir), { recursive: true });
      }
      for (const file of ['run-parallel.mjs', 'shard.mjs', 'output-capture.mjs']) {
        copyFileSync(new URL(file, import.meta.url), join(root, 'scripts/test', file));
      }
      writeFileSync(
        join(root, 'child.mjs'),
        `
      import { writeFileSync } from 'node:fs';
      writeFileSync(process.argv[2], String(process.pid));
      setInterval(() => {}, 1000);
    `
      );
      for (const name of ['first', 'second']) {
        writeFileSync(
          join(root, 'packages', `${name}.test.ts`),
          `
        import { test, expect } from 'bun:test';
        import { spawn } from 'node:child_process';
        import { existsSync, writeFileSync } from 'node:fs';
        test('${name}', async () => {
          writeFileSync('${name}.worker.pid', String(process.pid));
          spawn('node', ['child.mjs', '${name}.pid'], { stdio: 'inherit' });
          while (!existsSync('first.pid') || !existsSync('second.pid')) await Bun.sleep(10);
          ${name === 'first' ? 'expect(1).toBe(2);' : 'await Bun.sleep(60000);'}
        }, 65000);
      `
        );
      }
      const result = spawnSync(
        process.execPath,
        [join(root, 'scripts/test/run-parallel.mjs'), '--jobs', '2', '--fail-fast'],
        { encoding: 'utf8', timeout: 10000, env }
      );
      for (const name of ['first', 'second']) {
        const file = join(root, `${name}.pid`);
        if (existsSync(file)) pids.push(Number(readFileSync(file, 'utf8')));
      }
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Expected: 2');
      expect(pids).toHaveLength(2);
      // Allow init to reap descendants after their parent exits.
      await sleep(100);
      for (const pid of pids) {
        // Linux may retain an already-dead orphan as a zombie until init reaps it.
        const state = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' });
        expect(state.stdout.trim() === '' || state.stdout.trim().startsWith('Z')).toBe(true);
      }
    } finally {
      for (const pid of pids) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {}
      }
      rmSync(root, { recursive: true, force: true });
    }
  },
  15000
);
