import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  closeSync,
  openSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ImportGraph } from './check-reads-graph.ts';
import {
  CheckRunner,
  Fingerprints,
  counts,
  failedBatch,
  type ChildRun,
  type Exit,
  type Stream,
} from './check-reads-run.ts';
import { checkBatches, parseArguments, watchInputs } from './check-reads.ts';

const root = resolve(import.meta.dir, '../..');
const script: string = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts[
  'check:reads'
];
const checks = parseArguments(script.split(/\s+/).slice(2)).files;
const PASS = ' 2 pass\n 0 fail\n 5 expect() calls\nRan 2 tests across 1 file.\n';

const temporary: string[] = [];
afterEach(() => {
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});

function project(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'check-reads-test-'));
  temporary.push(dir);
  const write = (name: string, text: string) => {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), text);
  };
  for (const [name, text] of Object.entries(files)) write(name, text);
  return { dir, write };
}

interface FakeRun {
  file: string;
  killed: boolean;
  /** Write a chunk to the process's stderr before it exits. */
  write(chunk: string): void;
  finish(code?: number, output?: string, loaded?: string[]): Promise<void>;
}

function runner(
  dir: string,
  files: string[],
  jobs = 2,
  canStart?: () => boolean,
  batches?: Map<string, string[]>
) {
  const runs: FakeRun[] = [];
  const reports: string[] = [];
  const streams: Record<Stream, string> = { stdout: '', stderr: '' };
  const launch = (file: string, onStderr: (chunk: string) => void): ChildRun => {
    let end!: (exit: Exit) => void;
    const done = new Promise<Exit>((resolveDone) => (end = resolveDone));
    let written = '';
    const run: FakeRun = {
      file,
      killed: false,
      write(chunk) {
        written += chunk;
        onStderr(chunk);
      },
      // Bun writes test results to stderr.
      async finish(code = 0, output = PASS, loaded = []) {
        onStderr(output);
        end({ code, stdout: '', stderr: written + output, loaded });
        await done;
        await Bun.sleep(0);
      },
    };
    runs.push(run);
    return { done, kill: () => (run.killed = true) };
  };
  const checks = new CheckRunner({
    root: dir,
    files,
    jobs,
    launch,
    canStart,
    batches,
    report: (text, stream) => {
      reports.push(text);
      streams[stream] += text;
    },
  });
  return { checks, runs, reports, streams };
}

test('rerun only the adapter checks that load a changed bookmark hook', () => {
  expect(checks).toContain('scripts/bench/action-work.test.ts');
  const { checks: selection } = runner(root, checks);
  const react = selection.affected(['packages/react/src/editor/useBookmarks.ts']);
  const vue = selection.affected(['packages/vue/src/editor/useBookmarks.ts']);
  expect(react).toEqual(checks.filter((file) => file.startsWith('packages/react/test/')));
  expect(vue).toEqual(checks.filter((file) => file.startsWith('packages/vue/test/')));
  expect(react).toContain('packages/react/test/bookmark-dialog.test.tsx');
  expect(vue).toContain('packages/vue/test/bookmark-dialog.test.ts');
  // A core editor file reaches the generated actions and both adapters.
  const core = selection.affected(['packages/core/src/editor/docx-editor.ts']);
  expect(core).toEqual(
    checks.filter((file) => file !== 'scripts/bench/action-attribution.test.ts')
  );
  expect(selection.affected(['bunfig.toml'])).toEqual(checks);
  expect(selection.affected(['packages/core/package.json'])).toEqual(checks);
  expect(selection.affected(['scripts/test/preload-dom.ts'])).toEqual(checks);
  // Files that no check loads or reads, even when their names appear in a check module.
  for (const path of [
    'docs/site/content/index.mdx',
    'packages/core/README.md',
    'packages/react/LICENSE',
    'packages/react/src/styles/editor.css',
    'scripts/test/changed.mjs',
    'packages/core/src/no-such-directory/src',
  ])
    expect([path, selection.affected([path])]).toEqual([path, []]);
});

test('review each check module that reads files at runtime', () => {
  const graph = new ImportGraph(root);
  for (const file of checks) expect(graph.unknownReaders(graph.closure(file))).toEqual([]);
  // Each check process also loads the runner's own preload.
  expect(graph.unknownReaders(['scripts/bench/check-reads-loaded.ts'])).toEqual([]);
});

test('an unreviewed file reader makes its check depend on every change', () => {
  const readers = [
    "import { readFileSync } from 'node:fs'; readFileSync(process.argv[2]!);",
    "import { readFileSync as rd } from 'node:fs'; rd(process.argv[2]!);",
    "import { existsSync } from 'fs'; existsSync('data.bin');",
    "import { execSync } from 'node:child_process'; execSync('git show HEAD:data.bin');",
    "const fs = require('fs/promises'); void fs;",
    'await Bun.$`cat data.bin`;',
  ];
  for (const reader of readers) {
    const { dir } = project({
      'a.test.ts': "import './reader.ts';",
      'reader.ts': reader,
      'b.test.ts': '',
    });
    const { checks } = runner(dir, ['a.test.ts', 'b.test.ts']);
    expect([reader, checks.affected(['data.bin'])]).toEqual([reader, ['a.test.ts']]);
  }
});

test('follow a new module after an importer names it, and an imported data file', async () => {
  const { dir, write } = project({
    'a.test.ts': "import './b.ts';",
    'b.ts': 'export const b = 1;',
    'c.test.ts': "import shapes from './shapes.json'; const name = 'other.json';",
    'shapes.json': '{}',
  });
  const { checks, runs } = runner(dir, ['a.test.ts', 'c.test.ts']);
  checks.schedule(['a.test.ts', 'c.test.ts']);
  for (const run of runs) await run.finish();
  write('new.ts', 'export const value = 1;');
  expect(checks.affected(['new.ts'])).toEqual([]);
  write('b.ts', "export * from './new.ts';");
  expect(checks.affected(['b.ts'])).toEqual(['a.test.ts']);
  checks.schedule(['a.test.ts']);
  await runs[2]!.finish();
  write('new.ts', 'export const value = 2;');
  expect(checks.affected(['new.ts'])).toEqual(['a.test.ts']);
  write('shapes.json', '{"a":1}');
  expect(checks.affected(['shapes.json'])).toEqual(['c.test.ts']);
  // A name in the text is not a read.
  write('other.json', '{}');
  expect(checks.affected(['other.json'])).toEqual([]);
});

test('rerun an importer when a missing module appears, as a file or a moved directory', async () => {
  const { dir, write } = project({
    'a.test.ts': "import './later.ts';",
    'b.test.ts': "import './lib';",
    'c.test.ts': '',
  });
  const { checks, runs } = runner(dir, ['a.test.ts', 'b.test.ts', 'c.test.ts'], 3);
  checks.schedule(checks.files);
  for (const run of runs) await run.finish(1, ' 0 pass\n 1 fail\n');
  write('later.ts', 'export {};');
  expect(checks.affected(['later.ts'])).toEqual(['a.test.ts']);
  // A directory moved into place reports only its own name.
  write('staging/index.ts', 'export {};');
  renameSync(join(dir, 'staging'), join(dir, 'lib'));
  expect(checks.affected(['lib'])).toEqual(['b.test.ts']);
  expect(checks.inputs('b.test.ts').has('lib/index.ts')).toBe(true);
});

test('a moved or deleted directory reruns the checks that load files in it', async () => {
  const { dir } = project({
    'a.test.ts': "import './src/b.ts';",
    'src/b.ts': 'export const b = 1;',
    'c.test.ts': '',
  });
  const { checks, runs } = runner(dir, ['a.test.ts', 'c.test.ts']);
  checks.schedule(checks.files);
  for (const run of runs) await run.finish();
  expect(checks.affected(['src'])).toEqual([]);
  rmSync(join(dir, 'src'), { recursive: true });
  expect(checks.affected(['src'])).toEqual(['a.test.ts']);
});

test('a module that appears during a run makes the result stale', async () => {
  const { dir, write } = project({ 'a.test.ts': "import './later.ts';" });
  const { checks, runs } = runner(dir, ['a.test.ts']);
  checks.schedule(['a.test.ts']);
  write('later.ts', 'export {};');
  await runs[0]!.finish(1, ' 0 pass\n 1 fail\n');
  expect(runs).toHaveLength(2);
  expect(checks.summary(1, 0).text).toContain('not current: a.test.ts');
});

test('ignore a save without a content change, and rerun after a revert', async () => {
  const { dir, write } = project({
    'a.test.ts': "import './b.ts';",
    'b.ts': 'export const b = 1;',
  });
  const { checks, runs } = runner(dir, ['a.test.ts']);
  checks.schedule(['a.test.ts']);
  await runs[0]!.finish();
  utimesSync(join(dir, 'b.ts'), new Date(), new Date(Date.now() + 5000));
  expect(checks.affected(['b.ts'])).toEqual([]);
  write('b.ts', 'export const b = 2;');
  checks.schedule(checks.affected(['b.ts']));
  await runs[1]!.finish(1, ' 0 pass\n 1 fail\n 1 expect() calls\n');
  // The last result came from the edit, so the original content needs a new run.
  write('b.ts', 'export const b = 1;');
  expect(checks.affected(['b.ts'])).toEqual(['a.test.ts']);
});

test('a same-size write that keeps the file time is still a change', () => {
  const { dir, write } = project({ 'b.ts': 'export const b = 1;' });
  const prints = new Fingerprints(dir);
  const old = new Date(Date.now() - 60_000);
  utimesSync(join(dir, 'b.ts'), old, old);
  const first = prints.of('b.ts', true);
  write('b.ts', 'export const b = 2;');
  utimesSync(join(dir, 'b.ts'), old, old);
  expect(prints.of('b.ts')).not.toBe(first);
  expect(prints.of('b.ts', true)).not.toBe(first);
});

test('an input that changes during a run makes the result stale', async () => {
  const { dir, write } = project({
    'a.test.ts': "import './b.ts';",
    'b.ts': 'export const b = 1;',
  });
  const { checks, runs, reports } = runner(dir, ['a.test.ts']);
  checks.schedule(['a.test.ts']);
  // The watcher has not reported this write. The comparison at exit still finds it.
  write('b.ts', 'export const b = 9;');
  await runs[0]!.finish();
  expect(runs).toHaveLength(2);
  expect(reports.join('')).toContain('b.ts changed while a.test.ts ran');
  expect(checks.summary(1, 0).text).toContain('not current: a.test.ts');
  await runs[1]!.finish();
  expect(checks.summary(1, 0)).toMatchObject({ ok: true });
});

test('an edit stops the running check and discards its result', async () => {
  const { dir, write } = project({
    'a.test.ts': "import './b.ts';",
    'b.ts': 'export const b = 1;',
  });
  const { checks, runs } = runner(dir, ['a.test.ts'], 1);
  checks.schedule(['a.test.ts']);
  write('b.ts', 'export const b = 2;');
  checks.schedule(checks.affected(['b.ts']));
  expect(runs[0]!.killed).toBe(true);
  // The stopped process holds its job until it exits.
  expect(runs).toHaveLength(1);
  let idle = false;
  void checks.idle().then(() => (idle = true));
  await runs[0]!.finish(1, ' 0 pass\n 1 fail\n');
  expect(checks.results.size).toBe(0);
  expect(runs).toHaveLength(2);
  expect(idle).toBe(false);
  await runs[1]!.finish();
  expect(idle).toBe(true);
  expect(checks.summary(1, 0).text).toContain('PASS: 1 of 1 files current. 2 pass, 0 fail');
});

test('a module that the process loaded outside the static graph becomes an input', async () => {
  const { dir, write } = project({ 'a.test.ts': '', 'dynamic.ts': 'export const d = 1;' });
  utimesSync(join(dir, 'dynamic.ts'), new Date(0), new Date(0));
  const { checks, runs } = runner(dir, ['a.test.ts']);
  checks.schedule(['a.test.ts']);
  await runs[0]!.finish(0, PASS, [join(dir, 'dynamic.ts'), 'ws', join(dir, 'node_modules/x.js')]);
  // The module was written before the run started, so the result is current.
  expect(runs).toHaveLength(1);
  write('dynamic.ts', 'export const d = 2;');
  expect(checks.affected(['dynamic.ts'])).toEqual(['a.test.ts']);
  expect(checks.inputs('a.test.ts').has('ws')).toBe(false);
});

test('start another process only when the machine has room for it', async () => {
  const { dir } = project({ 'a.test.ts': '', 'b.test.ts': '' });
  const { checks, runs } = runner(dir, ['a.test.ts', 'b.test.ts'], 2, () => false);
  checks.schedule(checks.files);
  // One process always runs.
  expect(runs).toHaveLength(1);
  await runs[0]!.finish();
  expect(runs).toHaveLength(2);
  await runs[1]!.finish();
  checks.close();
});

test('send failures to stderr and test output to its own stream', async () => {
  const { dir } = project({ 'a.test.ts': '' });
  const { checks, runs, streams } = runner(dir, ['a.test.ts']);
  checks.schedule(['a.test.ts']);
  await runs[0]!.finish(1, '(fail) read limits\nReceived number of calls: 2\n 0 pass\n 1 fail\n');
  expect(streams.stderr).toContain('Received number of calls: 2');
  expect(streams.stdout).toBe('');
  expect(checks.summary(1, 0)).toMatchObject({ ok: false, stream: 'stderr' });
});

test('stream the first failure at once, and show each process output only once', async () => {
  const { dir } = project({ 'a.test.ts': '', 'b.test.ts': '' });
  const { checks, runs, streams } = runner(dir, ['a.test.ts', 'b.test.ts']);
  checks.schedule(checks.files);
  const [a, b] = runs as [FakeRun, FakeRun];
  a.write('a: Received number of calls: 2\n');
  expect(streams.stderr).toBe('');
  a.write('(fail) a read limits\n');
  expect(streams.stderr).toContain('a.test.ts has a failure');
  expect(streams.stderr).toContain('a: Received number of calls: 2\n(fail) a read limits\n');
  // A second failing process waits for its exit, so the outputs do not mix.
  b.write('(fail) b read limits\n');
  expect(streams.stderr).not.toContain('b read limits');
  a.write('a: more\n');
  expect(streams.stderr).toEndWith('a: more\n');
  await a.finish(1, ' 0 pass\n 1 fail\n');
  await b.finish(1, ' 0 pass\n 1 fail\n');
  expect(streams.stderr.match(/a: Received/g)).toHaveLength(1);
  expect(streams.stderr.match(/\(fail\) b read limits/g)).toHaveLength(1);
  expect(checks.results.get('a.test.ts')).toMatchObject({ fail: 1 });
});

test('mark a streamed failure from a stopped run as not current', async () => {
  const { dir, write } = project({ 'a.test.ts': "import './b.ts';", 'b.ts': '' });
  const { checks, runs, streams } = runner(dir, ['a.test.ts'], 1);
  checks.schedule(['a.test.ts']);
  runs[0]!.write('(fail) read limits\n');
  write('b.ts', 'export {};');
  checks.schedule(checks.affected(['b.ts']));
  expect(streams.stderr).toContain('Stopped a.test.ts. The failure above is not current.');
  await runs[0]!.finish(1, ' 1 fail\n');
  runs[1]!.write('(fail) read limits again\n');
  expect(streams.stderr).toContain('read limits again');
  await runs[1]!.finish();
});

test('report failures and inputs that never settle', async () => {
  const { dir, write } = project({ 'a.test.ts': "import './b.ts';", 'b.ts': '', 'c.test.ts': '' });
  const { checks, runs } = runner(dir, ['a.test.ts', 'c.test.ts']);
  const next = (file: string) => runs.filter((run) => run.file === file).at(-1)!;
  checks.schedule(['a.test.ts', 'c.test.ts']);
  expect(runs).toHaveLength(2);
  await next('c.test.ts').finish(1, ' 0 pass\n 1 fail\n 2 expect() calls\n');
  for (let index = 0; index < 3; index++) {
    write('b.ts', 'export const b = ' + index + ';');
    await next('a.test.ts').finish();
  }
  expect(runs.filter((run) => run.file === 'a.test.ts')).toHaveLength(3);
  const summary = checks.summary(4, 0);
  expect(summary.ok).toBe(false);
  expect(summary.text).toContain('not current: a.test.ts');
  expect(summary.text).toContain('failed: c.test.ts');
  expect(summary.text).toContain('1 of 2 files current');
});

test('read Bun counts and keep test name arguments for every process', () => {
  expect(counts(PASS)).toEqual({ pass: 2, fail: 0, expects: 5 });
  const parsed = parseArguments([
    './packages/react/test/a.test.tsx',
    '--watch',
    '--jobs',
    '3',
    '-t',
    'read limits',
    '--bail',
  ]);
  expect(parsed).toEqual({
    files: ['packages/react/test/a.test.tsx'],
    passthrough: ['-t', 'read limits', '--bail'],
    watching: true,
    jobs: 3,
  });
  expect(() => parseArguments(['--jobs', 'x'])).toThrow('--jobs');
  expect(() => parseArguments(['../outside.test.ts'])).toThrow('in this checkout');
});

test('exit with the result of the check processes', () => {
  const run = (pattern: string, ...args: string[]) =>
    spawnSync(
      process.execPath,
      [
        join(import.meta.dir, 'check-reads.ts'),
        './scripts/bench/action-attribution.test.ts',
        '-t',
        pattern,
        ...args,
      ],
      { cwd: root, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } }
    );
  const filter = 'read limits distinguish duplicate builds';
  const cold = run(filter);
  expect(cold.status).toBe(0);
  expect(cold.stderr).toContain('1 pass');
  expect(cold.stdout).not.toContain('files current');
  expect(run('no check has this name').status).toBe(1);
  const pass = run(filter, '--jobs', '1');
  expect(pass.status).toBe(0);
  expect(pass.stdout).toContain('PASS: 1 of 1 files current. 1 pass, 0 fail');
  const fail = run('no check has this name', '--jobs', '1');
  expect(fail.status).toBe(1);
  // `bench:actions --triage` pipes stdout, so every failure detail must be on stderr.
  expect(fail.stderr).toContain('matched 0 tests');
  expect(fail.stderr).toContain('failed: scripts/bench/action-attribution.test.ts');
  expect(fail.stdout).not.toContain('matched 0 tests');
}, 20_000);

for (const built of ['packages/i18n/dist/index.mjs', 'examples/shared/x.ts']) {
  test(
    'watch a loaded input at ' + built,
    async () => {
      const file = 'packages/i18n/test/locale.test.ts';
      const { dir, write } = project({
        [file]: "import '../../../" + built + "';",
        [built]: 'export const text = 1;',
        'scripts/other.ts': '',
      });
      const { checks, runs } = runner(dir, [file]);
      checks.schedule([file]);
      await runs[0]!.finish();
      expect(checks.summary(1, 0).ok).toBe(true);
      let stop = () => {};
      try {
        const changed = new Promise<string[]>((done, reject) => {
          const observer = watchInputs(
            dir,
            (paths) => {
              if (paths.includes(built)) done(checks.affected(paths));
            },
            reject
          );
          stop = observer;
          observer.include(checks.inputs(file));
        });
        write(built, 'export const text = 2;');
        const affected = await changed;
        expect(affected).toEqual([file]);
        checks.schedule(affected);
        expect(checks.summary(1, 0).ok).toBe(false);
        await runs[1]!.finish(1, ' 0 pass\n 1 fail\n');
        expect(checks.summary(1, 0).ok).toBe(false);
      } finally {
        stop();
        checks.close();
      }
    },
    15000
  );
}

test('colored terminal failures stream immediately and keep the result counts', async () => {
  const { dir } = project({ 'a.test.ts': '' });
  const { checks, runs, streams } = runner(dir, ['a.test.ts']);
  checks.schedule(checks.files);
  runs[0]!.write('\x1b[31m✗\x1b[0m missing result\n');
  expect(streams.stderr).toContain('missing result');
  await runs[0]!.finish(1, '\x1b[32m 3 pass\x1b[0m\n\x1b[31m 1 fail\x1b[0m\n');
  expect(checks.summary(1, 0).text).toContain('3 pass, 1 fail');
});

// Exercise the real child processes without importing the editor in each one.
// The two inputs must stay disjoint even if another check gains a read limit.
function filterProject() {
  const { dir, write } = project({
    'scripts/bench/reads.test.ts':
      "import { test, expect } from 'bun:test'; test('read limits for a generated check', () => expect(1).toBe(1));",
    'scripts/bench/other.test.ts':
      "import { test, expect } from 'bun:test'; test('unrelated check', () => expect(1).toBe(1));",
  });
  for (const suffix of ['', '-graph', '-run', '-loaded']) {
    const name = 'check-reads' + suffix + '.ts';
    write('scripts/bench/' + name, readFileSync(join(import.meta.dir, name), 'utf8'));
  }
  return dir;
}

test('a user filter can select one file but cannot silently select no tests', () => {
  const cwd = filterProject();
  const run = (pattern: string) =>
    spawnSync(
      process.execPath,
      [
        join(cwd, 'scripts/bench/check-reads.ts'),
        './scripts/bench/reads.test.ts',
        './scripts/bench/other.test.ts',
        '-t',
        'read limits',
        '-t',
        pattern,
        '--jobs',
        '1',
      ],
      { cwd, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } }
    );
  const some = run('read limits for a generated check');
  expect(some.status).toBe(0);
  expect(some.stdout).toContain('1 pass, 0 fail');
  const none = run('no matching test anywhere');
  expect(none.status).toBe(1);
  expect(none.stderr).toContain('matched 0 tests');
}, 30000);

test('on a small machine, batch editor setups and keep all input dependencies', async () => {
  const { dir, write } = project({
    'scripts/a.test.ts': '',
    'scripts/b.test.ts': '',
    'packages/react/test/a.test.ts': '',
    'packages/vue/test/b.test.ts': "import '../src/b';",
    'packages/vue/src/b.ts': 'export const b = 1;',
  });
  const files = [
    'scripts/a.test.ts',
    'packages/react/test/a.test.ts',
    'packages/vue/test/b.test.ts',
    'scripts/b.test.ts',
  ];
  expect(checkBatches(files, 8).size).toBe(0);
  const { checks, runs, streams } = runner(dir, files, 2, undefined, checkBatches(files, 2));
  checks.schedule(checks.files);
  expect(runs.map((r) => r.file)).toEqual(files.slice(0, 2));
  await runs[0]!.finish();
  expect(checks.summary(2, 0).text).toContain('2 of 4 files current');
  await runs[1]!.finish();
  expect(checks.completed).toBe(4);
  expect(checks.summary(checks.completed, 0).text).toContain('PASS: 4 of 4 files current. 4 pass');
  write('packages/vue/src/b.ts', 'export const b = 2;');
  const rerun = checks.affected(['packages/vue/src/b.ts']);
  expect(rerun).toEqual(['packages/react/test/a.test.ts']);
  checks.schedule(rerun);
  runs[2]!.write('packages/vue/test/b.test.ts:\n(fail) read limits for Vue\n');
  expect(streams.stderr).toContain('packages/vue/test/b.test.ts has a failure.');
  expect(streams.stderr).not.toContain('packages/react/test/a.test.ts has a failure.');
  await runs[2]!.finish(1, ' 0 pass\n 1 fail\n');
  expect(checks.summary(2, 0).ok).toBe(false);
  expect(checks.summary(2, 0).text).toContain('packages/vue/test/b.test.ts');
});

test('a matching test in one file cannot hide a missing or filtered file', () => {
  const cwd = filterProject();
  const run = (other: string, ...args: string[]) =>
    spawnSync(
      process.execPath,
      [
        join(cwd, 'scripts/bench/check-reads.ts'),
        './scripts/bench/reads.test.ts',
        './scripts/bench/' + other,
        '-t',
        'read limits',
        ...args,
      ],
      { cwd, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } }
    );
  // This file loads but has no test with that name.
  const filtered = run('other.test.ts');
  expect(filtered.status).toBe(1);
  expect(filtered.stderr).toContain('other.test.ts matched 0 tests');
  const gone = run('missing-reader.test.ts');
  expect(gone.status).toBe(1);
  expect(gone.stderr).toContain('missing-reader.test.ts');
  // Explicitly narrowing the active cases is allowed.
  expect(run('other.test.ts', '-t', 'read limits for a generated check').status).toBe(0);
}, 30000);

test('a batch identifies the failed file and keeps process errors separate', () => {
  const files = ['a.test.ts', 'b.test.ts'];
  expect(failedBatch(files, 'a.test.ts:\n(pass) a\nb.test.ts:\n(fail) b')).toBe('b.test.ts');
  expect(failedBatch(files, '[check:reads] a.test.ts matched 0 tests.')).toBe('a.test.ts');
  expect(failedBatch(files, 'exit 1')).toBe('batch (a.test.ts, b.test.ts)');
});

test('a stopped process releases stderr before it exits', async () => {
  const { dir } = project({ 'a.test.ts': '', 'b.test.ts': '' });
  const { checks, runs, streams } = runner(dir, ['a.test.ts', 'b.test.ts']);
  checks.schedule(checks.files);
  runs[0]!.write('(fail) superseded\n');
  checks.schedule(['a.test.ts']);
  runs[1]!.write('(fail) still current\n');
  expect(streams.stderr).toContain('b.test.ts has a failure.');
  expect(streams.stderr).toContain('still current');
  await runs[0]!.finish(1);
  await runs[1]!.finish(1);
  await runs[2]!.finish();
});

test('ignore a redirected log but still watch another log in the same folder', async () => {
  const { dir, write } = project({ 'packages/a.ts': '', 'scripts/a.ts': '' });
  const fd = openSync(join(dir, 'writer.log'), 'w');
  let stop = () => {};
  try {
    const changed = new Promise<string[]>((resolve, reject) => {
      stop = watchInputs(dir, resolve, reject, [fd]);
    });
    writeFileSync(fd, 'output');
    write('other.log', 'input');
    expect(await changed).toEqual(['other.log']);
  } finally {
    stop();
    closeSync(fd);
  }
}, 15000);

test('a missing input directory reports an error to the shutdown handler', async () => {
  const { dir } = project({ 'packages/a.ts': '', 'scripts/a.ts': '' });
  let stop = () => {};
  try {
    const error = new Promise<Error>((resolve) => {
      const observer = watchInputs(dir, () => {}, resolve);
      stop = observer;
      observer.include(['missing/import.ts']);
    });
    expect((await error).message).toContain('Cannot watch input missing/import.ts');
  } finally {
    stop();
  }
});
