// The watcher reuses the import list of each check until an import changes. Compare the
// reused lists with a new graph. Each process still records its own inputs when it starts.
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ImportGraph } from './check-reads-graph.ts';
import { runner } from './read-check-fixture.ts';

const folders: string[] = [];
afterEach(() => {
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'check-reads-reuse-'));
  folders.push(dir);
  const write = (name: string, text: string) => {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  };
  for (const [name, text] of Object.entries(files)) write(name, text);
  return { dir, write };
}

test('a save that keeps the imports of a module walks no closure again', () => {
  const { dir, write } = project({
    'a.test.ts': "import './hook';",
    'hook.ts': "import './reads';",
    'reads.ts': 'export {};',
    'other.ts': 'export {};',
  });
  const graph = new ImportGraph(dir);
  const first = graph.closure('a.test.ts');
  // A duplicate read and its repair change the text only.
  for (const text of ["import './reads'; query(); query();", "import './reads'; query();"]) {
    write('hook.ts', text);
    graph.forget(new Set(['hook.ts']));
    expect(graph.closure('a.test.ts')).toBe(first);
  }
  write('hook.ts', "import './reads'; import './other';");
  graph.forget(new Set(['hook.ts']));
  expect(graph.closure('a.test.ts').has('other.ts')).toBe(true);
  write('hook.ts', "import './reads';");
  graph.forget(new Set(['hook.ts']));
  expect(graph.closure('a.test.ts').has('other.ts')).toBe(false);
});

test('reused closures match a new graph after generated saves', () => {
  const modules = Array.from({ length: 8 }, (_, index) => `m${index}`);
  const tests = ['a.test.ts', 'b.test.ts', 'c.test.ts'];
  for (let seed = 1; seed <= 12; seed++) {
    let state = seed * 2654435761;
    const next = (limit: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return (state >>> 8) % limit;
    };
    const imports = () =>
      Array.from({ length: next(3) }, () => `import './m${next(modules.length)}';`).join('\n');
    const texts = new Map(modules.map((name) => [name + '.ts', imports()]));
    const { dir, write } = project(Object.fromEntries(texts));
    for (const [index, file] of tests.entries()) write(file, `import './m${index}';`);
    const graph = new ImportGraph(dir);
    for (const file of tests) graph.closure(file);
    for (let round = 0; round < 25; round++) {
      const saved = new Set<string>();
      for (let count = 1 + next(3); count > 0; count--) {
        const path = modules[next(modules.length)]! + '.ts';
        // Half of the saves change only the body.
        if (next(2)) texts.set(path, imports());
        write(path, texts.get(path)! + `\nexport const round = ${round};`);
        saved.add(path);
      }
      // One event can name every saved file, or each file can have its own event.
      if (next(2)) graph.forget(saved);
      else for (const path of saved) graph.forget(new Set([path]));
      const fresh = new ImportGraph(dir);
      for (const file of tests)
        expect([seed, round, file, [...graph.closure(file)].sort()]).toEqual([
          seed,
          round,
          file,
          [...fresh.closure(file)].sort(),
        ]);
    }
  }
});

// Two checks import the same file. The first process starts, and then the file changes.
// The second check records its inputs after that edit.
function editBetweenStarts() {
  const original = 'export const reads = 1;';
  const edited = 'export const reads = 1 + 1;';
  const { dir, write } = project({
    'a.test.ts': "import './s';",
    'b.test.ts': "import './s';",
    's.ts': original,
  });
  const files = ['a.test.ts', 'b.test.ts'];
  let edits = 0;
  const { checks, runs, reports } = runner(dir, files, 2, undefined, undefined, () => {
    if (!edits++) write('s.ts', edited);
  });
  checks.schedule(files);
  expect(runs.map((run) => run.file)).toEqual(files);
  return { checks, runs, reports, revert: () => write('s.ts', original) };
}

test('a check that starts after an edit reruns when the edit is reverted', async () => {
  const { checks, runs, reports, revert } = editBetweenStarts();
  // No watch event arrives. Only the comparison at exit can find the difference.
  revert();
  await runs[0]!.finish();
  await runs[1]!.finish();
  expect(runs.map((run) => run.file)).toEqual(['a.test.ts', 'b.test.ts', 'b.test.ts']);
  expect(reports.join('')).toContain('s.ts changed while b.test.ts ran');
  expect(checks.summary(2, 0).text).toContain('not current: b.test.ts');
  await runs[2]!.finish();
  expect(checks.summary(3, 0).ok).toBe(true);
});

test('an edit between two starts reruns only the check that started before it', async () => {
  const { checks, runs, reports } = editBetweenStarts();
  await runs[0]!.finish();
  await runs[1]!.finish();
  expect(runs.map((run) => run.file)).toEqual(['a.test.ts', 'b.test.ts', 'a.test.ts']);
  expect(reports.join('')).toContain('s.ts changed while a.test.ts ran');
  expect(reports.join('')).not.toContain('while b.test.ts ran');
  await runs[2]!.finish();
  expect(checks.summary(3, 0).ok).toBe(true);
});
