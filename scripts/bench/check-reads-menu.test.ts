import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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
