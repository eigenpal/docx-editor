import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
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
import { splitWords } from './check-reads-contract.ts';
import { ImportGraph, PRELOADS, REGISTRY_CHECK } from './check-reads-graph.ts';
import { CheckRunner, Fingerprints, counts, failedBatch } from './check-reads-run.ts';
import { PASS, runner, type FakeRun } from './read-check-fixture.ts';
import { checkBatches, parseArguments, watchInputs } from './check-reads.ts';

const root = resolve(import.meta.dir, '../..');
const script: string = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts[
  'check:reads'
];
const checks = parseArguments(splitWords(script)!.slice(2)).files;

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

test('rerun only the adapter checks that load a changed bookmark hook', () => {
  expect(checks).toContain('scripts/bench/action-work.test.ts');
  const { checks: selection } = runner(root, checks);
  const react = selection.affected(['packages/react/src/editor/useBookmarks.ts']);
  const vue = selection.affected(['packages/vue/src/editor/useBookmarks.ts']);
  expect(react).toEqual(checks.filter((file) => file.startsWith('packages/react/test/')));
  expect(vue).toEqual(checks.filter((file) => file.startsWith('packages/vue/test/')));
  expect(react).toContain('packages/react/test/bookmark-dialog.test.tsx');
  expect(vue).toContain('packages/vue/test/bookmark-dialog.test.ts');
  // A core editor file reaches the generated actions and both adapters. No registered owner
  // loads this one, so the registry check keeps its result.
  const core = selection.affected(['packages/core/src/editor/docx-editor.ts']);
  expect(core).toEqual(
    checks.filter(
      (file) =>
        file !== REGISTRY_CHECK &&
        file !== 'scripts/bench/action-attribution.test.ts' &&
        file !== 'scripts/bench/action-selectors.test.ts'
    )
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

test('selector faults depend only on the recorder and their own output', () => {
  const faults = 'scripts/bench/action-selectors.test.ts';
  const recorder = 'scripts/bench/action-selectors.ts';
  const adapter = 'packages/vue/test/action-selectors.test.ts';
  const helper = 'packages/vue/test/helpers/action-location.ts';
  const control = 'packages/vue/src/editor/useBookmarks.ts';
  const { dir } = project({
    [faults]: [
      "import { readFileSync } from 'node:fs';",
      "import './action-selectors.ts';",
      "export const callers = (dir) => readFileSync(dir + '/callers');",
    ].join('\n'),
    [recorder]: "import './action-evidence.ts';",
    'scripts/bench/action-evidence.ts': "import { appendFileSync } from 'node:fs';",
    [adapter]: [
      "import '../../../scripts/bench/action-selectors.ts';",
      "import './helpers/action-location.ts';",
      "import '../src/editor/useBookmarks.ts';",
    ].join('\n'),
    [helper]: "import { readFileSync } from 'node:fs';",
    [control]: 'export const useBookmarks = () => [];',
  });
  const { checks } = runner(dir, [faults, adapter]);
  expect(checks.affected([recorder])).toEqual([faults, adapter]);
  expect(checks.affected([control])).toEqual([adapter]);
  expect(checks.affected([helper])).toEqual([adapter]);
  expect(checks.affected([faults])).toEqual([faults]);
  expect(checks.affected(['docs/site/content/index.mdx'])).toEqual([]);
});

test('rerun the checks that write or compare work reports when the writer changes', () => {
  const work = 'scripts/bench/action-work.test.ts';
  const pages = 'scripts/bench/action-pages.ts';
  const triage = 'scripts/bench/action-triage.ts';
  const report = 'scripts/bench/action-report-comment.mjs';
  const write = "import { appendFileSync } from 'node:fs';";
  const { dir } = project({
    [work]: write + "import './action-pages.ts'; import './action-triage.ts';",
    [pages]: write,
    [triage]: "import { readFileSync } from 'node:fs'; import './action-report-comment.mjs';",
    [report]: "import { readFileSync } from 'node:fs';",
  });
  const { checks } = runner(dir, [work]);
  for (const file of [work, pages, triage, report])
    expect([file, checks.affected([file])]).toEqual([file, [work]]);
  expect(checks.affected(['packages/vue/src/editor/useBookmarks.ts'])).toEqual([]);
});

test('review each check module that reads files at runtime', () => {
  const graph = new ImportGraph(root);
  for (const file of checks) expect(graph.unknownReaders(graph.closure(file))).toEqual([]);
  // Each check process also loads the runner's own preload.
  expect(graph.unknownReaders(['scripts/bench/check-reads-loaded.ts'])).toEqual([]);
});

// A check with two editors can import the fixture loaders of the collaboration tests by mistake.
// The watcher then reruns it after every save in either adapter.
test('rerun the review control check for its own sources, not for an adapter', () => {
  const check = 'scripts/bench/action-review-controls.test.ts';
  expect(checks).toContain(check);
  const graph = new ImportGraph(root);
  const inputs = graph.closure(check);
  expect(graph.unknownReaders(inputs)).toEqual([]);
  expect([...inputs]).toContain('packages/core/src/binding/review-patch.ts');
  expect([...inputs]).toContain('packages/pro/src/collaboration/document-session.ts');
  expect([...inputs].filter((path) => /^packages\/(react|vue)\/src\//.test(path))).toEqual([]);
});

test('rerun a handler check for the executed source and handler list only', () => {
  const check = 'scripts/bench/action-pointer.test.ts';
  const handler = 'packages/core/src/editor/surface-pointer.ts';
  const registry = 'scripts/bench/action-handlers.json';
  const witness = 'scripts/bench/action-handler-witness.ts';
  const surface = 'packages/core/src/editor/paginated-surface.ts';
  const { dir } = project({
    [check]:
      "import './action-handler-witness.ts'; import '../../packages/core/src/editor/paginated-surface.ts';",
    [surface]: "import './surface-pointer.ts';",
    'factory.test.ts': "import './scripts/bench/action-handler-witness.ts';",
    [handler]: 'export function onPointerDown() {}',
    [registry]: '{"surface-pointer.ts":["onPointerDown"]}',
    [witness]: [
      "import { readFileSync } from 'node:fs';",
      "import handlers from './action-handlers.json';",
      "export const source = () => readFileSync('packages/core/src/editor/' + Object.keys(handlers)[0]);",
    ].join('\n'),
  });
  const { checks } = runner(dir, [check]);
  for (const input of [witness, registry, surface, handler]) {
    expect([input, checks.affected([input])]).toEqual([input, [check]]);
  }
  expect(checks.affected(['packages/react/src/editor/useBookmarks.ts'])).toEqual([]);
  // With no surface in the graph, keep the conservative fallback.
  const factory = runner(dir, ['factory.test.ts']).checks;
  expect(factory.affected([surface])).toEqual(['factory.test.ts']);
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

/** A new process resolves `specifier` and returns the path relative to `dir`. */
function freshResolve(dir: string, from: string, specifier: string) {
  const code = 'console.log(Bun.resolveSync(process.argv[1], process.argv[2]))';
  const run = spawnSync(process.execPath, ['-e', code, specifier, join(dir, from)], {
    encoding: 'utf8',
  });
  return run.stdout.trim().slice(dir.length + 1);
}

test('a new, deleted or moved file that replaces a resolved module reruns its importers', async () => {
  const { dir, write } = project({
    'a.test.ts': "import './src/helper';",
    'b.test.ts': "import './src/helper.js';",
    'c.test.ts': "import './lib';",
    'd.test.ts': "import './src/a.ts';",
    'src/a.ts': "export * from './other';",
    'src/helper.js': 'export {};',
    'src/other.js': 'export {};',
    'lib/index.js': 'export {};',
    'e.test.ts': "await import('./src/late');",
    'src/late.js': 'export {};',
  });
  const files = ['a.test.ts', 'b.test.ts', 'c.test.ts', 'd.test.ts', 'e.test.ts'];
  const { checks, runs } = runner(dir, files, 5);
  checks.schedule(files);
  for (const run of runs) await run.finish();
  const step = (path: string, change: () => void) => {
    change();
    return checks.affected([path]);
  };
  // An import without an extension loads `helper.ts` first. An import that names
  // `helper.js` still loads that file because an exact match takes priority.
  expect(step('src/helper.ts', () => write('src/helper.ts', 'export {};'))).toEqual(['a.test.ts']);
  expect(checks.inputs('a.test.ts').has('src/helper.ts')).toBe(true);
  expect(checks.inputs('b.test.ts').has('src/helper.ts')).toBe(false);
  expect(freshResolve(dir, '.', './src/helper')).toBe('src/helper.ts');
  expect(freshResolve(dir, '.', './src/helper.js')).toBe('src/helper.js');
  // A later edit of the new module reruns its check.
  write('src/helper.ts', 'export const changed = 1;');
  expect(checks.affected(['src/helper.ts'])).toEqual(['a.test.ts']);
  // Deleting `helper.ts` restores the dependency on `helper.js`.
  expect(step('src/helper.ts', () => rmSync(join(dir, 'src/helper.ts')))).toEqual(['a.test.ts']);
  expect(checks.inputs('a.test.ts').has('src/helper.js')).toBe(true);
  // The resolver sees each new change in the same directory.
  expect(step('src/helper.tsx', () => write('src/helper.tsx', 'export {};'))).toEqual([
    'a.test.ts',
  ]);
  expect(freshResolve(dir, '.', './src/helper')).toBe('src/helper.tsx');
  // An index file, and a file next to the directory.
  expect(step('lib/index.ts', () => write('lib/index.ts', 'export {};'))).toEqual(['c.test.ts']);
  expect(step('lib.ts', () => write('lib.ts', 'export {};'))).toEqual(['c.test.ts']);
  expect(checks.inputs('c.test.ts').has('lib.ts')).toBe(true);
  expect(freshResolve(dir, '.', './lib')).toBe('lib.ts');
  // A transitive import, through a rename.
  write('src/staged.ts', 'export {};');
  renameSync(join(dir, 'src/staged.ts'), join(dir, 'src/other.ts'));
  expect(checks.affected(['src/staged.ts', 'src/other.ts'])).toEqual(['d.test.ts']);
  expect(checks.inputs('d.test.ts').has('src/other.ts')).toBe(true);
  // A dynamic import with a literal specifier is in the graph.
  expect(step('src/late.ts', () => write('src/late.ts', 'export {};'))).toEqual(['e.test.ts']);
  // Files that replace nothing.
  for (const path of ['src/helper.test.ts', 'src/helper.d.ts', 'src/helper.ts.map', 'libs.ts'])
    expect([path, step(path, () => write(path, ''))]).toEqual([path, []]);
});

test('a file that can replace a module loaded at runtime reruns its check', async () => {
  const { dir, write } = project({
    'a.test.ts': "const name = './plugin'; await import(name);",
    'plugin.js': 'export {};',
    'b.test.ts': '',
  });
  const { checks, runs } = runner(dir, ['a.test.ts', 'b.test.ts']);
  checks.schedule(checks.files);
  await runs[0]!.finish(0, PASS, [join(dir, 'plugin.js')]);
  await runs[1]!.finish();
  write('plugin.ts', 'export {};');
  expect(checks.affected(['plugin.ts'])).toEqual(['a.test.ts']);
  write('plugin.css', '');
  expect(checks.affected(['plugin.css'])).toEqual([]);
});

test('a save of a resolved module resolves no import again', async () => {
  const reads: string[] = [];
  const { dir, write } = project({
    'a.test.ts': "import './src/helper';",
    'src/helper.js': "import './dep';",
    'src/dep.ts': 'export {};',
  });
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
  reads.length = 0;
  write('src/helper.js', "import './dep'; export const changed = 1;");
  expect(checks.affected(['src/helper.js'])).toEqual(['a.test.ts']);
  // Only the saved file is read again.
  expect(reads).toEqual(['src/helper.js']);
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

/** A small deterministic generator, so a failure names the seed that reproduces it. */
function random(seed: number) {
  let state = seed >>> 0 || 1;
  return (count: number) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % count;
  };
}

/**
 * A new process follows every import from each check file.
 * It resolves the modules without using the cache in this process.
 */
function freshClosures(dir: string, files: string[]) {
  const code = `
    const { readFileSync } = require('node:fs');
    const { dirname, join, relative } = require('node:path');
    const root = process.argv[1];
    const scanner = new Bun.Transpiler({ loader: 'ts' });
    const out = {};
    for (const file of process.argv.slice(2)) {
      const seen = new Set();
      const stack = [file];
      while (stack.length) {
        const path = stack.pop();
        if (seen.has(path)) continue;
        seen.add(path);
        for (const item of scanner.scanImports(readFileSync(join(root, path), 'utf8'))) {
          try {
            stack.push(relative(root, Bun.resolveSync(item.path, dirname(join(root, path)))));
          } catch {}
        }
      }
      out[file] = [...seen].sort();
    }
    console.log(JSON.stringify(out));`;
  const run = spawnSync(process.execPath, ['-e', code, dir, ...files], { encoding: 'utf8' });
  return JSON.parse(run.stdout) as Record<string, string[]>;
}

test('the graph matches a new process after generated moves', async () => {
  const names = ['helper', 'lib', 'util'];
  const dirs = ['src', 'src/lib', 'lib'];
  const extensions = ['.ts', '.js', '.tsx'];
  const specifiers = [
    './helper',
    './helper.js',
    './lib',
    './util',
    '../helper',
    '../lib',
    './lib/util',
    // Path aliases give the graph only the target.
    '@/helper',
    '@/lib',
    '@/lib/util',
  ];
  // Moved directories give one event for the directory, not for each file in it.
  const moves = ['src/lib', 'lib'];
  for (const seed of [1, 7, 42, 2981, 5, 99]) {
    const next = random(seed);
    const pick = <T>(items: readonly T[]) => items[next(items.length)]!;
    const candidates = dirs.flatMap((dir) =>
      [...names.map((name) => dir + '/' + name), dir + '/index'].flatMap((stem) =>
        extensions.map((extension) => stem + extension)
      )
    );
    const module = () =>
      Array.from({ length: 2 }, () => `import '${pick(specifiers)}';`).join('\n');
    const files: Record<string, string> = {
      'tsconfig.json': JSON.stringify({ compilerOptions: { paths: { '@/*': ['./src/*'] } } }),
    };
    for (const path of candidates) if (next(3) === 0) files[path] = module();
    const tests = ['a.test.ts', 'b.test.ts', 'c.test.ts'];
    for (const [index, test] of tests.entries())
      files[test] = `import './${dirs[index]}/helper';\nimport './${dirs[index]}';`;
    const { dir, write } = project(files);
    const { checks, runs } = runner(dir, tests, tests.length);
    checks.schedule(tests);
    for (const run of runs) await run.finish();
    for (let round = 0; round < 10; round++) {
      // Add or delete one to three candidate modules, move a directory away and back, or
      // rewrite a check.
      const changed: string[] = [];
      for (let count = 1 + next(3); count > 0; count--) {
        if (next(4) === 0) {
          const from = pick(moves);
          const [a, b] = existsSync(join(dir, from))
            ? [from, from + '-moved']
            : [from + '-moved', from];
          // A write can create the directory again after it moved away.
          if (!existsSync(join(dir, a)) || existsSync(join(dir, b))) continue;
          renameSync(join(dir, a), join(dir, b));
          changed.push(a, b);
          continue;
        }
        if (next(3) === 0) {
          // A check can drop a module and import it again after other changes.
          const file = pick(tests);
          write(file, module());
          changed.push(file);
          continue;
        }
        const path = pick(candidates);
        changed.push(path);
        if (existsSync(join(dir, path))) rmSync(join(dir, path));
        else write(path, module());
      }
      if (!changed.length) continue;
      const before = new Map(tests.map((file) => [file, [...checks.inputs(file)]]));
      const affected = checks.affected(changed);
      const fresh = freshClosures(dir, tests);
      for (const file of tests) {
        const inputs = [...checks.inputs(file)].filter((path) => !PRELOADS.includes(path));
        const label = `seed ${seed}, round ${round}, ${file}, ${changed.join(' ')}`;
        expect([label, inputs.sort()]).toEqual([label, fresh[file]!]);
        const old = before.get(file)!.filter((path) => !PRELOADS.includes(path));
        // A file whose closure changed runs again.
        if (fresh[file]!.join() !== old.sort().join())
          expect([label, affected.includes(file)]).toEqual([label, true]);
      }
    }
  }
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

test('a file that replaces a loaded module during a run makes the result stale without an event', async () => {
  const { dir, write } = project({
    'a.test.ts': "import './src/helper';",
    'b.test.ts': "import './src/helper';",
    'c.test.ts': "import './lib';",
    'src/helper.js': 'export {};',
    'lib/index.js': 'export {};',
  });
  const files = ['a.test.ts', 'b.test.ts', 'c.test.ts'];
  const { checks, runs, reports } = runner(dir, files, 3);
  const loaded = (...paths: string[]) => paths.map((path) => join(dir, path));
  checks.schedule(files);
  await runs[1]!.finish(0, PASS, loaded('b.test.ts', 'src/helper.js'));
  // The process has loaded `helper.js` when `helper.ts` appears. The watcher has not
  // reported it, and it can drop the event.
  write('src/helper.ts', 'export {};');
  await runs[0]!.finish(0, PASS, loaded('a.test.ts', 'src/helper.js'));
  expect(reports.join('')).toContain('src/helper.ts changed while a.test.ts ran');
  expect(checks.inputs('a.test.ts').has('src/helper.ts')).toBe(true);
  // The other importer has a result already. It runs again too.
  expect(
    runs
      .slice(3)
      .map((run) => run.file)
      .sort()
  ).toEqual(['a.test.ts', 'b.test.ts']);
  // A file next to the directory of an index module.
  write('lib.ts', 'export {};');
  await runs[2]!.finish(0, PASS, loaded('c.test.ts', 'lib/index.js'));
  expect(reports.join('')).toContain('lib.ts changed while c.test.ts ran');
  for (const run of runs.slice(3)) {
    const module = run.file === 'c.test.ts' ? 'lib.ts' : 'src/helper.ts';
    await run.finish(0, PASS, loaded(run.file, module));
  }
  expect(checks.summary(3, 0)).toMatchObject({ ok: true });
  // The late event changes nothing.
  expect(checks.affected(['src/helper.ts', 'lib.ts'])).toEqual([]);
});

test('a module that is added and deleted again during a run makes the result stale', async () => {
  const { dir, write } = project({
    'a.test.ts': "import './src/helper';",
    'src/helper.js': 'export {};',
    'src/helper.ts': 'export {};',
  });
  // Old file times, so only the directory shows the change.
  const old = new Date(Date.now() - 60_000);
  for (const path of ['a.test.ts', 'src/helper.js', 'src/helper.ts'])
    utimesSync(join(dir, path), old, old);
  const { checks, runs, reports } = runner(dir, ['a.test.ts']);
  const loaded = (...paths: string[]) => paths.map((path) => join(dir, path));
  checks.schedule(['a.test.ts']);
  // The process loads `helper.js` while `helper.ts` is away, then it returns unchanged.
  rmSync(join(dir, 'src/helper.ts'));
  write('src/helper.ts', 'export {};');
  utimesSync(join(dir, 'src/helper.ts'), old, old);
  await runs[0]!.finish(0, PASS, loaded('a.test.ts', 'src/helper.js'));
  expect(reports.join('')).toContain('src/helper.ts changed while a.test.ts ran');
  expect(runs).toHaveLength(2);
  await runs[1]!.finish(0, PASS, loaded('a.test.ts', 'src/helper.ts'));
  expect(checks.summary(1, 0)).toMatchObject({ ok: true });
  // A module that is loaded, then deleted.
  write('src/helper.tsx', 'export {};');
  checks.schedule(['a.test.ts']);
  rmSync(join(dir, 'src/helper.tsx'));
  await runs[2]!.finish(0, PASS, loaded('a.test.ts', 'src/helper.tsx'));
  expect(runs).toHaveLength(4);
});

test('a save, a scratch file or a directory time change keeps a result current', async () => {
  const { dir, write } = project({
    'a.test.ts': "import './src/helper';",
    'src/helper.ts': 'export {};',
  });
  const { checks, runs } = runner(dir, ['a.test.ts']);
  const loaded = [join(dir, 'a.test.ts'), join(dir, 'src/helper.ts')];
  checks.schedule(['a.test.ts']);
  // An editor saves through a temporary file and a rename. The content stays the same.
  write('src/.helper.ts.swp', 'export {};');
  renameSync(join(dir, 'src/.helper.ts.swp'), join(dir, 'src/helper.ts'));
  // A test writes scratch output next to its modules, and removes some of it.
  write('src/output.log', 'log');
  write('src/helper.tmp', '');
  rmSync(join(dir, 'src/helper.tmp'));
  const later = new Date(Date.now() + 5000);
  utimesSync(join(dir, 'src'), later, later);
  await runs[0]!.finish(0, PASS, loaded);
  expect(runs).toHaveLength(1);
  expect(checks.summary(1, 0)).toMatchObject({ ok: true });
});

test('a directory that changes during every run stops after a bounded number of runs', async () => {
  const { dir, write } = project({
    'a.test.ts': "import './src/helper';",
    'src/helper.js': 'export {};',
  });
  const { checks, runs } = runner(dir, ['a.test.ts']);
  checks.schedule(['a.test.ts']);
  for (let index = 0; index < 5 && runs[index]; index++) {
    const add = !existsSync(join(dir, 'src/helper.ts'));
    if (add) write('src/helper.ts', 'export {};');
    else rmSync(join(dir, 'src/helper.ts'));
    const module = add ? 'src/helper.js' : 'src/helper.ts';
    await runs[index]!.finish(0, PASS, [join(dir, 'a.test.ts'), join(dir, module)]);
  }
  expect(runs).toHaveLength(3);
  expect(checks.summary(1, 0).text).toContain('not current: a.test.ts');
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

test('read test counts and keep test name arguments for every process', () => {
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
    required: ['packages/react/test/a.test.tsx'],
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
  for (const suffix of ['', '-contract', '-dirs', '-graph', '-omitted', '-run', '-loaded']) {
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
  runs[2]!.write('packages/vue/test/b.test.ts:\n(fail) read limits for the second adapter\n');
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
