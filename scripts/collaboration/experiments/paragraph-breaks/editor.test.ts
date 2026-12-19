import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { expectedResult, orders, scenarios, type Scenario } from './cases.ts';
import { checkSplitAlignment, editorReplay } from './editor.ts';

// These controls must always pass on real editors. The diagnostic suite also
// covers known failures. Do not copy their observed output into expectations.
const suffix: Scenario = {
  name: 'typing after moved text',
  seed: ['A', 'B', 'D'],
  alice: [['type', 1, 1, 'X']],
  bob: [['join', 1]],
  joined: ['ABX', 'D'],
  undone: ['A', 'BX', 'D'],
};

for (const ids of orders) {
  test(`Enter uses the store's split alignment, Alice=${ids.alice}`, async () => {
    await checkSplitAlignment(ids);
  });

  for (const name of ['observed deletion', 'identical joins', suffix.name]) {
    test(`editor, ${name}, Alice=${ids.alice}, Bob=${ids.bob}`, async () => {
      const scenario = [suffix, ...scenarios].find((s) => s.name === name)!;
      expect(await editorReplay(scenario, ids)).toEqual(expectedResult(scenario, ids));
    });
  }
}

test('a command beyond the visible text cannot pass by moving the caret', async () => {
  const invalid: Scenario = { ...suffix, alice: [['type', 1, 2, 'X']] };
  await expect(editorReplay(invalid, orders[0]!)).rejects.toThrow('Invalid offset');
});

function compare(...args: string[]) {
  const cli = resolve(import.meta.dir, 'compare.ts');
  return Bun.spawnSync([Bun.which('bun')!, cli, '--json', ...args]);
}

test('listing cases cannot count as a successful editor verification', () => {
  const listing = compare('--list', '--populated');
  expect(listing.exitCode).toBe(0);
  expect(JSON.parse(listing.stdout.toString())).toEqual([
    'populated/original',
    'populated/received',
  ]);
  const ambiguous = compare('--list', '--verify-editor');
  expect(ambiguous.exitCode).toBe(1);
  expect(ambiguous.stderr.toString()).toContain('--list does not verify the editor');
});

test('the negative control can fail while the editor and retained breaks both pass', () => {
  const result = compare('--case', 'identical joins', '--verify-editor');
  expect(result.exitCode).toBe(0);
  const rows = result.stdout
    .toString()
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  expect(rows.map(({ mode, passed, total }) => [mode, passed, total])).toEqual([
    ['editor', 2, 2],
    ['erase', 0, 2],
    ['retain', 2, 2],
  ]);
  expect(rows[1].details.map((d: { firstDifference: string }) => d.firstDifference)).toEqual([
    'undone',
    'undone',
  ]);
});
