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
  symlinkSync,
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
/** A `tsconfig.json` that maps `@/*` to `dir`. */
const alias = (dir: string) =>
  JSON.stringify({ compilerOptions: { paths: { '@/*': [`./${dir}/*`] } } });
const ALIASED = check("import { ok } from '@/x';");
const NESTED = "export { ok } from '@/x';";
const main = (file: string) => JSON.stringify({ name: 'pkg', main: file });

function bunTest(dir: string, loadedFile?: string, file = CHECK) {
  const preload = ['--preload', join(import.meta.dir, 'check-reads-loaded.ts')];
  return {
    args: ['test', ...(loadedFile ? preload : []), './' + file],
    options: {
      cwd: dir,
      env: { ...process.env, CHECK_READS_LOADED: loadedFile, CHECK_READS_WATCH: '1' },
    },
  };
}

/** A real check process that reports the modules it loaded, as the watcher starts it. */
function launch(dir: string, loadedFile: string, file?: string): ChildRun {
  const { args, options } = bunTest(dir, loadedFile, file);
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

interface Case {
  files: Record<string, string>;
  /** Links by path, as the package manager makes them for a workspace. */
  links?: Record<string, string>;
  steps: Step[];
}

const cases: Record<string, Case> = {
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
  'an optional import of a new path alias target': {
    files: { [CHECK]: ALIASED, 'tsconfig.json': alias('a'), 'a/x.ts': OK, 'b/x.ts': OPTIONAL },
    steps: [
      save('tsconfig.json', alias('b'), 'pass'),
      save('b/opt.ts', 'export {};', 'fail'),
      save('tsconfig.json', alias('a'), 'pass'),
      // The old target no longer counts.
      remove('b/opt.ts', 'current'),
      save('tsconfig.json', alias('b'), 'pass'),
    ],
  },
  'a repaired path alias target': {
    files: { [CHECK]: ALIASED, 'tsconfig.json': alias('a'), 'a/x.ts': OK, 'b/x.ts': BROKEN },
    steps: [
      save('tsconfig.json', alias('b'), 'fail'),
      save('b/x.ts', OK, 'pass'),
      // A save can leave the configuration incomplete.
      save('tsconfig.json', '{"compilerOptions":', 'fail'),
      save('tsconfig.json', alias('a'), 'pass'),
      remove('tsconfig.json', 'fail'),
    ],
  },
  'a path alias from a module several directories below the configuration': {
    files: {
      [CHECK]: check("import { ok } from './lib/deep/in/k';"),
      'src/lib/deep/in/k.ts': NESTED,
      'tsconfig.base.json': alias('a'),
      'src/tsconfig.json': '{"extends":"../tsconfig.base.json"}',
      'a/x.ts': OK,
      'b/x.ts': OPTIONAL,
      'src/c/x.ts': "export { ok } from './deep';",
      'src/c/deep.ts': BROKEN,
    },
    steps: [
      save('tsconfig.base.json', alias('b'), 'pass'),
      save('b/opt.ts', 'export {};', 'fail'),
      // The nearest configuration decides.
      save('src/tsconfig.json', alias('c'), 'fail'),
      save('src/c/deep.ts', OK, 'pass'),
    ],
  },
  'a configuration change while no check imports the module': {
    files: {
      [CHECK]: check("import { ok } from './lib/k';"),
      ...KEEP,
      'src/lib/k.ts': NESTED,
      'tsconfig.json': alias('a'),
      'a/x.ts': OK,
      'b/x.ts': OPTIONAL,
    },
    steps: [
      save(CHECK, UNUSED, 'pass'),
      save('tsconfig.json', alias('b'), 'pass'),
      save(CHECK, check("import { ok } from './lib/k';"), 'pass'),
      save('b/opt.ts', 'export {};', 'fail'),
    ],
  },
  'a configuration change after a save below an unused module': {
    files: {
      [CHECK]: UNUSED,
      ...KEEP,
      'src/lib/k.ts': NESTED,
      'tsconfig.json': alias('a'),
      'a/x.ts': OK,
      'b/x.ts': OPTIONAL,
    },
    steps: [
      save('src/lib/deep/other.ts', 'export {};', 'current'),
      save('tsconfig.json', alias('b'), 'pass'),
      save(CHECK, check("import { ok } from './lib/k';"), 'pass'),
      save('b/opt.ts', 'export {};', 'fail'),
    ],
  },
  'a configuration change in the same event as files below it': {
    files: {
      [CHECK]: check("import { ok } from './lib/k';"),
      'src/lib/k.ts': NESTED,
      'tsconfig.json': alias('a'),
      'a/x.ts': OK,
      'b/x.ts': OPTIONAL,
    },
    steps: [
      {
        event: ['src/lib/other.ts', 'src/lib/deep/other.ts', 'tsconfig.json'],
        edit({ write }) {
          write('src/lib/other.ts', 'export {};');
          write('src/lib/deep/other.ts', 'export {};');
          write('tsconfig.json', alias('b'));
        },
        status: 'pass',
      },
      save('b/opt.ts', 'export {};', 'fail'),
    ],
  },
  'a new main module of a directory': {
    files: {
      [CHECK]: check("import { ok } from './lib';"),
      'src/lib/package.json': main('dist/a.js'),
      'src/lib/dist/a.js': OK,
      'src/lib/dist/b.js': OPTIONAL,
    },
    steps: [
      save('src/lib/package.json', main('dist/b.js'), 'pass'),
      save('src/lib/dist/opt.js', 'export {};', 'fail'),
      remove('src/lib/dist/opt.js', 'pass'),
    ],
  },
  'a new main module of a linked package': {
    files: {
      [CHECK]: check("import { ok } from '@scope/pkg';"),
      'packages/pkg/package.json': main('a.js'),
      'packages/pkg/a.js': OK,
      'packages/pkg/b.js': OPTIONAL,
    },
    links: { 'node_modules/@scope/pkg': '../../packages/pkg' },
    steps: [
      save('packages/pkg/package.json', main('b.js'), 'pass'),
      save('packages/pkg/opt.js', 'export {};', 'fail'),
      remove('packages/pkg/opt.js', 'pass'),
    ],
  },
  'a moved directory above every directory that an import used': {
    files: {
      [CHECK]: check("import './lib/m/deep/in/x'; import './keep'; const ok = true;"),
      ...KEEP,
      'src/lib/m/deep/in/x.ts': 'export {};',
      'src/lib/m/helper.js': OK,
      'src/next/m/deep/in/x.ts': 'export {};',
      'src/next/m/helper.js': OK,
      'src/next/m/helper.ts': OPTIONAL,
    },
    steps: [
      {
        event: ['src/lib'],
        edit(files) {
          files.remove('src/lib');
          files.move('src/next', 'src/lib');
        },
        status: 'current',
      },
      save(CHECK, check("import { ok } from './lib/m/helper';"), 'pass'),
      save('src/lib/m/opt.ts', 'export {};', 'fail'),
      remove('src/lib/m/opt.ts', 'pass'),
    ],
  },
  'a moved directory that supplies a missing path alias': {
    files: {
      [CHECK]: check("import { ok } from '@/gen/in/x';"),
      'tsconfig.json': alias('src'),
      'src/next/in/x.ts': OPTIONAL,
    },
    steps: [
      { event: ['src/gen'], edit: (files) => files.move('src/next', 'src/gen'), status: 'pass' },
      save('src/gen/in/opt.ts', 'export {};', 'fail'),
    ],
  },
};

for (const [name, { files, links, steps }] of Object.entries(cases)) {
  test(
    name,
    async () => {
      const scratch = project(files);
      const { dir } = scratch;
      for (const [path, target] of Object.entries(links ?? {})) {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        symlinkSync(target, join(dir, path));
      }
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
  const scans = spyOn(graph['listed'], Symbol.iterator);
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
    expect(scans).not.toHaveBeenCalled();
    // A configuration change refreshes each known directory once. Each file reads its
    // imports again when it starts.
    write('tsconfig.json', '{}');
    expect(work(['tsconfig.json', 'src/a.ts'])).toEqual({
      directories: ['', 'lib', 'src', 'src/deep'],
      reads: [],
    });
    checks.inputs('a.test.ts');
    // A moved directory gives one event. Refresh only the directories below it that an
    // import used.
    renameSync(join(dir, 'src'), join(dir, 'moved'));
    expect(work(['src']).directories).toEqual(['', 'src', 'src/deep']);
  } finally {
    resolver.mockRestore();
  }
});

test('a second configuration change before any check reads its imports', () => {
  const { dir, write } = project({
    [CHECK]: "import 'pkg'; import '@/x';",
    'packages/pkg/package.json': main('a.js'),
    'tsconfig.json': alias('a'),
  });
  for (const name of ['a', 'b', 'c']) {
    write(`packages/pkg/${name}.js`, OK);
    write(`${name}/x.ts`, OK);
  }
  mkdirSync(join(dir, 'node_modules'));
  symlinkSync('../packages/pkg', join(dir, 'node_modules/pkg'));
  const graph = new ImportGraph(dir);
  graph.closure(CHECK);
  for (const name of ['b', 'c']) {
    write('packages/pkg/package.json', main(name + '.js'));
    graph.forget(new Set(['packages/pkg/package.json']));
    write('tsconfig.json', alias(name));
    graph.forget(new Set(['tsconfig.json']));
  }
  const files = graph.closure(CHECK);
  expect([files.has('packages/pkg/c.js'), files.has('c/x.ts')]).toEqual([true, true]);
});

test('a package entry point changes while a repaired check waits to start', async () => {
  const first = 'src/first.test.ts';
  const { dir, write } = project({
    [first]: "import { test } from 'bun:test'; import './s'; test('first', () => {});",
    [CHECK]: check("import { ok } from 'pkg';"),
    'src/s.ts': 'export {};',
    'packages/pkg/package.json': main('a.js'),
    'packages/pkg/b.js': OPTIONAL,
  });
  mkdirSync(join(dir, 'node_modules'));
  symlinkSync('../packages/pkg', join(dir, 'node_modules/pkg'));
  const output = mkdtempSync(join(tmpdir(), 'check-reads-loaded-'));
  temporary.push(output);
  const started: string[] = [];
  let released = Promise.resolve();
  const checks = new CheckRunner({
    root: dir,
    files: [first, CHECK],
    jobs: 1,
    report: () => {},
    launch(file) {
      const loadedFile = join(output, String(started.push(file)));
      return { done: released.then(() => launch(dir, loadedFile, file).done), kill() {} };
    },
  });
  const event = (path: string) => {
    const affected = checks.affected([path]);
    checks.schedule(affected);
    return affected;
  };
  const status = () => checks.summary(0, 0).text.split('.')[0];
  checks.schedule(checks.files);
  await checks.idle();
  expect(status()).toBe('[check:reads] FAIL: 2 of 2 files current');

  // The first check holds the only process, so the repaired check waits.
  let release!: () => void;
  released = new Promise((done) => (release = done));
  started.length = 0;
  write('src/s.ts', 'export const saved = 1;');
  expect(event('src/s.ts')).toEqual([first]);
  write('packages/pkg/a.js', OK);
  expect(event('packages/pkg/a.js')).toEqual([CHECK]);
  write('packages/pkg/package.json', main('b.js'));
  event('packages/pkg/package.json');
  expect(started).toEqual([first]);
  release();
  await checks.idle();
  expect(status()).toBe('[check:reads] PASS: 2 of 2 files current');

  write('packages/pkg/opt.js', 'export {};');
  expect(event('packages/pkg/opt.js')).toEqual([CHECK]);
  await checks.idle();
  const { args, options } = bunTest(dir);
  expect(spawnSync(process.execPath, args, options).status).toBe(1);
  expect(status()).toBe('[check:reads] FAIL: 2 of 2 files current');
}, 30_000);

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

test('the watcher follows a changed path alias and package entry point', async () => {
  const target = (path: string) =>
    JSON.stringify({ compilerOptions: { paths: { '@x': [`./${path}.ts`] } } });
  const { dir, write, remove } = checkout({
    't.test.ts': check(
      "import { ok as alias } from '@x'; import { ok as entry } from './lib';\nconst ok = alias && entry;"
    ),
    'tsconfig.json': target('a'),
    'a.ts': OK,
    'b.ts': OPTIONAL,
    'lib/package.json': main('a.js'),
    'lib/a.js': OK,
    'lib/b.js': "export { ok } from './deep';",
    'lib/deep.js': BROKEN,
  });
  await watching(dir, async (after) => {
    await after(() => write('tsconfig.json', target('b')), PASSED);
    await after(() => write('opt.ts', 'export {};'), FAILED);
    await after(() => remove('opt.ts'), PASSED);
    await after(() => write('lib/package.json', main('b.js')), FAILED);
    await after(() => write('lib/deep.js', OK), PASSED);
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
