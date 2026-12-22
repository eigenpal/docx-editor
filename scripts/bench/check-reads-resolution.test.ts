// A new, deleted or moved file can change the module that an import loads. The watcher must
// follow that change even when no check imports the name yet, or when the importer comes back
// after a later edit. Each check here runs in a real `bun test` process, and its status is
// compared with a new process that has no resolver cache.
import { afterEach, expect, spyOn, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ImportGraph } from './check-reads-graph.ts';
import { CheckRunner, type ChildRun, type Exit } from './check-reads-run.ts';
import { start } from './read-check-fixture.ts';

const temporary: string[] = [];
afterEach(() => {
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});

function project(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'check-reads-resolution-'));
  temporary.push(dir);
  const write = (name: string, text: string) => {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  };
  for (const [name, text] of Object.entries(files)) write(name, text);
  return {
    dir,
    write,
    remove: (name: string) => rmSync(join(dir, name), { recursive: true }),
    move: (from: string, to: string) => renameSync(join(dir, from), join(dir, to)),
  };
}
type Project = ReturnType<typeof project>;

const CHECK = 'src/t.test.ts';
/** A check that passes while `ok` is true. */
const check = (imports: string) =>
  `import { test, expect } from 'bun:test';\n${imports}\n` +
  "test('ok', () => { expect(ok).toBe(true); });\n";
/** This check does not import `helper`. The resolver still lists its directory. */
const UNUSED = check("import './keep'; const ok = true;");
const USED = check("import { ok } from './helper';");
const OK = 'export const ok = true;';
/** `ok` becomes false when the optional module exists. */
const OPTIONAL = "export let ok = true;\ntry { await import('./opt'); ok = false; } catch {}\n";
const BROKEN = 'export const = ;';
const KEEP = { 'src/keep.ts': 'export {};' };

function bunTest(dir: string, loadedFile?: string) {
  const preload = ['--preload', join(import.meta.dir, 'check-reads-loaded.ts')];
  return {
    args: ['test', ...(loadedFile ? preload : []), './' + CHECK],
    options: {
      cwd: dir,
      env: { ...process.env, CHECK_READS_LOADED: loadedFile, CHECK_READS_WATCH: '1' },
    },
  };
}

/** A real check process that reports the modules it loaded, as the watcher starts it. */
function launch(dir: string, loadedFile: string): ChildRun {
  const { args, options } = bunTest(dir, loadedFile);
  const child = spawn(process.execPath, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stdout.resume();
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
  const done = new Promise<Exit>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => {
      // A check that fails to load can exit without a report.
      let loaded: string[] = [];
      try {
        loaded = JSON.parse(readFileSync(loadedFile, 'utf8')).loaded;
      } catch {}
      resolve({ code: code ?? 1, stdout: '', stderr, loaded });
    });
  });
  return { done, kill: () => child.kill() };
}

interface Step {
  /** The paths in the file event. */
  event: string[];
  edit(project: Project): void;
  /** The status after the event. `current` means that the check does not run again. */
  status: 'pass' | 'fail' | 'current';
}
const save = (path: string, text: string, status: Step['status']): Step => ({
  event: [path],
  edit: ({ write }) => write(path, text),
  status,
});
const remove = (path: string, status: Step['status']): Step => ({
  event: [path],
  edit: (files) => files.remove(path),
  status,
});
const move = (from: string, to: string, status: Step['status']): Step => ({
  event: [from, to],
  edit: (files) => files.move(from, to),
  status,
});

const cases: Record<string, { files: Record<string, string>; steps: Step[] }> = {
  'a new helper.ts replaces helper.js before a check imports it': {
    files: { [CHECK]: UNUSED, ...KEEP, 'src/helper.js': OK },
    steps: [
      save('src/helper.ts', OPTIONAL, 'current'),
      save(CHECK, USED, 'pass'),
      save('src/opt.ts', 'export {};', 'fail'),
      remove('src/opt.ts', 'pass'),
    ],
  },
  'control: helper.ts exists at the start': {
    files: { [CHECK]: USED, 'src/helper.js': OK, 'src/helper.ts': OPTIONAL },
    steps: [save('src/opt.ts', 'export {};', 'fail'), remove('src/opt.ts', 'pass')],
  },
  'a repaired dependency of a new helper.ts': {
    files: { [CHECK]: UNUSED, ...KEEP, 'src/helper.js': OK, 'src/deep.ts': BROKEN },
    steps: [
      save('src/helper.ts', "export { ok } from './deep';", 'current'),
      save(CHECK, USED, 'fail'),
      save('src/deep.ts', OK, 'pass'),
      save('src/deep.ts', BROKEN, 'fail'),
    ],
  },
  'deleting helper.ts restores helper.js before a check imports it': {
    files: { [CHECK]: UNUSED, ...KEEP, 'src/helper.js': OPTIONAL, 'src/helper.ts': OK },
    steps: [
      remove('src/helper.ts', 'current'),
      save(CHECK, USED, 'pass'),
      save('src/opt.ts', 'export {};', 'fail'),
      remove('src/opt.ts', 'pass'),
    ],
  },
  'a rename to helper.ts, then a rename away': {
    files: { [CHECK]: UNUSED, ...KEEP, 'src/helper.js': OK, 'src/staged.ts': OPTIONAL },
    steps: [
      move('src/staged.ts', 'src/helper.ts', 'current'),
      save(CHECK, USED, 'pass'),
      save('src/opt.ts', 'export {};', 'fail'),
      move('src/helper.ts', 'src/staged.ts', 'pass'),
    ],
  },
  'a new file replaces an import of a module that leaves and returns': {
    files: { [CHECK]: USED, ...KEEP, 'src/helper.ts': "export * from './b';", 'src/b.js': OK },
    steps: [
      save(CHECK, UNUSED, 'pass'),
      save('src/b.ts', OPTIONAL, 'current'),
      save(CHECK, USED, 'pass'),
      save('src/opt.ts', 'export {};', 'fail'),
      remove('src/opt.ts', 'pass'),
    ],
  },
  'a missing import of a module that leaves and returns': {
    files: { [CHECK]: USED, ...KEEP, 'src/helper.ts': "export * from './b';" },
    steps: [
      save(CHECK, UNUSED, 'pass'),
      save('src/b.ts', "export * from './deep';", 'current'),
      save(CHECK, USED, 'fail'),
      save('src/deep.ts', OK, 'pass'),
    ],
  },
  'a deleted import of a module that leaves and returns': {
    files: {
      [CHECK]: USED,
      ...KEEP,
      'src/helper.ts': "export * from './b';",
      'src/b.js': OPTIONAL,
      'src/b.ts': OK,
    },
    steps: [
      save(CHECK, UNUSED, 'pass'),
      remove('src/b.ts', 'current'),
      save(CHECK, USED, 'pass'),
      save('src/opt.ts', 'export {};', 'fail'),
      remove('src/opt.ts', 'pass'),
    ],
  },
  'a moved directory that no check imports': {
    files: {
      [CHECK]: check("import './lib/deep/none'; import './keep'; const ok = true;"),
      ...KEEP,
      'src/lib/deep/helper.js': OK,
      'src/next/deep/helper.js': OK,
      'src/next/deep/helper.ts': OPTIONAL,
    },
    steps: [
      save(CHECK, UNUSED, 'pass'),
      {
        event: ['src/lib', 'src/next'],
        edit(files) {
          files.remove('src/lib');
          files.move('src/next', 'src/lib');
        },
        status: 'current',
      },
      save(CHECK, check("import { ok } from './lib/deep/helper';"), 'pass'),
      save('src/lib/deep/opt.ts', 'export {};', 'fail'),
      remove('src/lib/deep/opt.ts', 'pass'),
    ],
  },
  'a new module in the same event as a configuration change': {
    files: { [CHECK]: USED, 'src/helper.js': OK, 'package.json': '{}' },
    steps: [
      {
        event: ['package.json', 'src/helper.ts'],
        edit({ write }) {
          write('package.json', '{"private":true}');
          write('src/helper.ts', OPTIONAL);
        },
        status: 'pass',
      },
      save('src/opt.ts', 'export {};', 'fail'),
      remove('src/opt.ts', 'pass'),
    ],
  },
};

for (const [name, { files, steps }] of Object.entries(cases)) {
  test(
    name,
    async () => {
      const scratch = project(files);
      const { dir } = scratch;
      const output = mkdtempSync(join(tmpdir(), 'check-reads-loaded-'));
      temporary.push(output);
      let runs = 0;
      const checks = new CheckRunner({
        root: dir,
        files: [CHECK],
        jobs: 1,
        report: () => {},
        launch: () => launch(dir, join(output, String(++runs))),
      });
      checks.schedule(checks.files);
      await checks.idle();
      const seen: string[] = [];
      const expected: string[] = [];
      for (const { event, edit, status } of steps) {
        edit(scratch);
        const affected = checks.affected(event);
        checks.schedule(affected);
        await checks.idle();
        const { ok, text } = checks.summary(affected.length, 0);
        const label = event.join(' + ') + ': ';
        seen.push(label + (affected.length ? (ok ? 'pass' : 'fail') : 'current'));
        expected.push(label + status);
        // The status that the watcher reports is the status of a new process.
        const { args, options } = bunTest(dir);
        const fresh = spawnSync(process.execPath, args, options).status === 0;
        expect([label, text.split('.')[0]]).toEqual([
          label,
          `[check:reads] ${fresh ? 'PASS' : 'FAIL'}: 1 of 1 files current`,
        ]);
      }
      expect(seen).toEqual(expected);
    },
    30_000
  );
}

test('a save refreshes one directory, and a burst refreshes each directory once', () => {
  const { dir, write } = project({
    'a.test.ts': "import './src/a'; import './lib/b';",
    'src/a.ts': "import './deep/c';",
    'src/deep/c.ts': 'export {};',
    'lib/b.ts': 'export {};',
  });
  const reads: string[] = [];
  const graph = new ImportGraph(dir, (path) => {
    reads.push(path);
    return readFileSync(join(dir, path), 'utf8');
  });
  const checks = new CheckRunner({
    root: dir,
    files: ['a.test.ts'],
    jobs: 1,
    graph,
    launch: () => ({ done: new Promise(() => {}), kill() {} }),
  });
  checks.inputs('a.test.ts');
  const resolver = spyOn(Bun, 'resolveSync');
  try {
    /** The directories that the resolver lists again, and the modules that the graph reads. */
    const work = (paths: string[]) => {
      resolver.mockClear();
      reads.length = 0;
      checks.affected(paths);
      const misses = resolver.mock.calls.filter(([name]) => name.includes('no-such-module'));
      return { directories: misses.map(([, from]) => from.slice(dir.length + 1)).sort(), reads };
    };
    write('src/a.ts', "import './deep/c'; export const changed = 1;");
    expect(work(['src/a.ts'])).toEqual({ directories: ['src'], reads: ['src/a.ts'] });
    const burst = Array.from({ length: 50 }, (_, index) => `src/new-${index}.ts`);
    for (const path of burst) write(path, 'export {};');
    expect(work([...burst, 'lib/b.ts'])).toEqual({
      directories: ['lib', 'src'],
      reads: ['lib/b.ts'],
    });
    // A moved directory gives one event. Refresh only the directories below it that an
    // import used.
    renameSync(join(dir, 'src'), join(dir, 'moved'));
    expect(work(['src']).directories).toEqual(['', 'src', 'src/deep']);
  } finally {
    resolver.mockRestore();
  }
});

/** A scratch checkout with the real runner and one check. */
function checkout(files: Record<string, string>) {
  const scratch = project({
    'scripts/test/preload-dom.ts': 'export {};',
    'packages/vue/test/bun-plugin-jsx.ts': 'export {};',
    'package.json': JSON.stringify({
      scripts: { 'check:reads': 'bun scripts/bench/check-reads.ts ./packages/p/t.test.ts' },
    }),
  });
  mkdirSync(join(scratch.dir, 'scripts/bench'), { recursive: true });
  for (const name of readdirSync(import.meta.dir)) {
    if (/^check-reads.*\.ts$/.test(name) && !name.includes('.test.'))
      copyFileSync(join(import.meta.dir, name), join(scratch.dir, 'scripts/bench', name));
  }
  const write = (name: string, text: string) => scratch.write('packages/p/' + name, text);
  for (const [name, text] of Object.entries(files)) write(name, text);
  return {
    dir: scratch.dir,
    write,
    remove: (name: string) => scratch.remove('packages/p/' + name),
  };
}

/** Watch real file events. `after` makes an edit and waits for the next line with `text`. */
async function watching(
  dir: string,
  steps: (after: (edit: () => void, text: string) => Promise<void>) => Promise<void>
) {
  const run = start(dir, ['run', 'check:reads', '--watch']);
  try {
    await run.waitFor('[check:reads] Watching.');
    await steps(async (edit, text) => {
      const from = run.output().length;
      edit();
      await run.waitFor(text, from);
    });
  } finally {
    run.stop();
    await run.exited();
  }
}

const PASSED = '[check:reads] PASS: 1 of 1 files current.';
const FAILED = '[check:reads] FAIL: 1 of 1 files current.';

test('the watcher finds a failure through a module that replaced another one', async () => {
  const { dir, write, remove } = checkout({
    't.test.ts': UNUSED,
    'keep.ts': 'export {};',
    'helper.js': OK,
  });
  await watching(dir, async (after) => {
    await after(
      () => write('helper.ts', OPTIONAL),
      'packages/p/helper.ts changed. Every result stays current.'
    );
    await after(() => write('t.test.ts', USED), PASSED);
    await after(() => write('opt.ts', 'export {};'), FAILED);
    await after(() => remove('opt.ts'), PASSED);
  });
}, 60_000);

test('the watcher runs a failed check again after a repair below a new module', async () => {
  const { dir, write } = checkout({
    't.test.ts': UNUSED,
    'keep.ts': 'export {};',
    'helper.js': OK,
    'deep.ts': BROKEN,
  });
  await watching(dir, async (after) => {
    await after(
      () => write('helper.ts', "export { ok } from './deep';"),
      'packages/p/helper.ts changed. Every result stays current.'
    );
    await after(() => write('t.test.ts', USED), FAILED);
    await after(() => write('deep.ts', OK), PASSED);
  });
}, 60_000);
