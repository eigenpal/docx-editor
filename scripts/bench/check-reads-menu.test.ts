import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkBatches, defaultJobs } from './check-reads.ts';
import { ImportGraph } from './check-reads-graph.ts';
import { runner } from './read-check-fixture.ts';

const react = 'packages/react/test/action-list-table.test.tsx';
const vue = 'packages/vue/test/action-list-table.test.ts';
const helper = 'scripts/bench/action-list-table-case.ts';
const reactSource = 'packages/react/src/editor/contextmenu/unused.tsx';
const vueSource = 'packages/vue/src/editor/contextmenu/unused.ts';
const folders: string[] = [];

afterEach(() => {
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'check-menu-sources-'));
  folders.push(dir);
  const write = (file: string, text = 'export {};') => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  };
  write(helper, "import { readFileSync } from 'node:fs'; export const read = readFileSync;");
  for (const file of [react, vue])
    write(file, "import '../../../scripts/bench/action-list-table-case.ts';");
  write(reactSource);
  write(vueSource);
  return { dir, write, ...runner(dir, [react, vue]) };
}

test('the menu checks read even unimported editor sources from their own adapter', async () => {
  const { dir, write, checks, runs } = fixture();
  const graph = new ImportGraph(dir);
  expect(graph.unknownReaders(graph.closure(react))).toEqual([]);
  expect(graph.unknownReaders([helper])).toEqual([helper]);
  expect(checks.affected(['docs/guide.md'])).toEqual([]);
  expect(checks.affected([reactSource])).toEqual([react]);
  expect(checks.affected([vueSource])).toEqual([vue]);
  expect(checks.affected([helper])).toEqual([react, vue]);
  checks.schedule([react, vue]);
  await Promise.all(runs.map((run) => run.finish()));
  write(reactSource);
  expect(checks.affected([reactSource])).toEqual([]);
  write(reactSource, 'export const one = 1;');
  expect(checks.affected([reactSource])).toEqual([react]);
  renameSync(join(dir, vueSource), join(dir, vueSource + '.bak'));
  expect(checks.affected(['packages/vue/src/editor/contextmenu'])).toEqual([vue]);
  const added = 'packages/react/src/editor/deep/another/menu.ts';
  write(added);
  expect(checks.affected(['packages/react/src/editor/deep'])).toEqual([react]);
});

test.each(['add', 'modify', 'remove'])(
  'discard menu evidence on %s without a watch event',
  async (op) => {
    const { dir, write, checks, runs } = fixture();
    const added = 'packages/react/src/editor/deep/initially-empty/menu.ts';
    mkdirSync(dirname(join(dir, added)), { recursive: true });
    checks.schedule([react, vue]);
    if (op === 'add') write(added);
    if (op === 'modify') write(reactSource, 'export const other = 2;');
    if (op === 'remove') rmSync(join(dir, reactSource));
    await runs[0]!.finish();
    await runs[1]!.finish();
    expect(runs.map((run) => run.file)).toEqual([react, vue, react]);
    await runs[2]!.finish();
    expect(runs).toHaveLength(3);
    expect(checks.summary(2, 0).text).not.toContain('not current');
  }
);

test('adapter batches can start together when CPUs and memory allow', () => {
  // Budget after the operating system reserve. Each worker needs 1.5 GiB.
  const room = 12 * 2 ** 30;
  expect([1, 2, 3, 4, 5, 8, 24].map((cpus) => defaultJobs(10, true, cpus, room))).toEqual([
    1, 1, 2, 3, 2, 4, 6,
  ]);
  expect(defaultJobs(10, false, 4, room)).toBe(2);
  expect(defaultJobs(10, false, 3, room)).toBe(1);
  expect(defaultJobs(1, true, 4, room)).toBe(1);
  expect(defaultJobs(10, true, 4, 3 * 2 ** 30)).toBe(2);
  expect(defaultJobs(10, true, 4, 0)).toBe(1);
  expect(defaultJobs(10, true, 4, -1)).toBe(1);
});

test.each([3, 4])('a menu edit reruns only its adapter batch on %i CPUs', async (cpus) => {
  const { dir, write } = fixture();
  const reactExtra = 'packages/react/test/bookmark-dialog.test.tsx';
  const vueExtra = 'packages/vue/test/bookmark-dialog.test.ts';
  write(reactExtra);
  write(vueExtra);
  const files = [react, vue, reactExtra, vueExtra];
  const batches = checkBatches(files, cpus);
  const { checks, runs } = runner(dir, files, 2, undefined, batches);
  checks.schedule(checks.files);
  expect(runs.map((run) => run.file)).toEqual([react, vue]);
  await Promise.all(runs.map((run) => run.finish()));
  expect(checks.completed).toBe(4);
  write(reactSource, 'export const updated = true;');
  expect(checks.affected([reactSource])).toEqual([react]);
  checks.schedule([react]);
  await runs[2]!.finish();
  expect(checks.summary(2, 0).text).toContain('PASS: 4 of 4 files current. 4 pass');
  write(vueExtra, 'export const changed = true;');
  expect(checks.affected([vueExtra])).toEqual([vue]);
  write(helper, 'export const updated = true;');
  expect(checks.affected([helper])).toEqual([react, vue]);
});
