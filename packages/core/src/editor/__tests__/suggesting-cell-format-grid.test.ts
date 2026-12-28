// The record of the table grid that a save writes beside a suggested cell format
// (`w:tblGridChange`, ECMA-376 Part 1 §17.13.5.33). It names the columns that the table has, so
// another application that rejects the format (`w:tcPrChange`, §17.13.5.36) keeps them. The
// author sees one change, and no record comes when no cell holds a suggested format.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import type { EditorCommand } from '../../contracts/editor.ts';
import { reviewItemKey } from '../../store/index.ts';
import type { DocxEditorInstance } from '../docx-editor.ts';
import {
  cards,
  decide,
  fill,
  mark,
  p,
  PLAIN,
  run,
  select,
  SHD,
  suggestingTables,
  table,
  tableXml,
  tc,
  tr,
  WIDTH,
} from './suggesting-cell-format-fixtures.ts';

const { open, cleanup } = suggestingTables();
afterEach(cleanup);

const columns = (count: number) => '<w:gridCol w:w="2000"/>'.repeat(count);
/** What a saved grid of `count` columns holds, with or without a record. */
const saved = (count: number, recorded: boolean) =>
  columns(count) +
  (recorded ? `<w:tblGridChange><w:tblGrid>${columns(count)}</w:tblGrid></w:tblGridChange>` : '');
/** The content of the outer table's grid, without the id of the record. */
const grid = async (editor: DocxEditorInstance) =>
  /<w:tblGrid>(.*?)<\/w:tblGrid>(?=<w:tr\b|<\/w:tbl>|<w:sdt\b)/s
    .exec(await tableXml(editor))![1]!
    .replace(/<w:tblGridChange w:id="\d+">/, '<w:tblGridChange>');
const direct = (editor: DocxEditorInstance, command: EditorCommand) => {
  editor.surface!.setEditingMode('edit');
  run(editor, command);
  editor.surface!.setEditingMode('suggest');
};

const FORMATS: readonly [string, EditorCommand][] = [
  ['a fill', fill('FFEE00')],
  ['a vertical alignment', { type: 'setTableCellVerticalAlignment', alignment: 'center' }],
  ['no borders', { type: 'setTableBorders', scope: 'none', target: 'all' }],
];
for (const [name, command] of FORMATS)
  describe(name, () => {
    test('records the grid once and shows one change', async () => {
      const editor = open();
      const former = await tableXml(editor);
      select(editor, [0, 0]);
      run(editor, command);
      expect(await grid(editor)).toBe(saved(2, true));
      select(editor, [1, 1]);
      run(editor, command);
      expect(await grid(editor)).toBe(saved(2, true));
      expect(cards(editor)).toHaveLength(1);
      editor.exec({ type: 'undo' });
      editor.exec({ type: 'undo' });
      expect(await tableXml(editor)).toBe(former);
      editor.exec({ type: 'redo' });
      expect(await grid(editor)).toBe(saved(2, true));
    });

    for (const action of ['accept', 'reject'] as const)
      test(`${action} takes the record away`, async () => {
        const editor = open();
        const former = await tableXml(editor);
        select(editor, [0, 0]);
        run(editor, command);
        decide(editor, action, 'format');
        const xml = await tableXml(editor);
        expect(xml).not.toContain('Change');
        expect(xml === former).toBe(action === 'reject');
      });
  });

describe('three pending changes of one table', () => {
  const setup = () => {
    const names = ['a', 'b', 'c'];
    const editor = open(table(...names.map((name) => tr(tc(`${name}1`) + tc(`${name}2`)))));
    for (const [row, author] of ['Writer', 'Other', 'Writer'].entries()) {
      editor.setAuthor(author);
      select(editor, [row, 0]);
      run(editor, fill('FFEE00'));
    }
    expect(cards(editor)).toHaveLength(3);
    return editor;
  };

  for (const [order, at] of [
    ['first to last', 0],
    ['last to first', -1],
  ] as const)
    for (const action of ['accept', 'reject'] as const)
      test(`${action} each one, ${order}: the record goes with the last`, async () => {
        const editor = setup();
        for (let left = 3; left > 0; left -= 1) {
          expect(await grid(editor)).toBe(saved(2, true));
          const key = reviewItemKey(cards(editor).at(at)!);
          const decided =
            action === 'accept' ? editor.acceptReviewItem(key) : editor.rejectReviewItem(key);
          expect(decided).toMatchObject({ ok: true });
          expect(cards(editor)).toHaveLength(left - 1);
        }
        expect(await tableXml(editor)).not.toContain('Change');
      });
});

test('the author who takes the only format back leaves no record', async () => {
  const editor = open(table(tr(tc('a1', WIDTH + SHD) + tc('a2'))));
  const former = await tableXml(editor);
  select(editor, [0, 0]);
  run(editor, fill('FFEE00'));
  expect(await grid(editor)).toBe(saved(2, true));
  run(editor, fill('AABBCC'));
  expect(await tableXml(editor)).toBe(former);
});

describe('columns that change beside a pending format', () => {
  for (const [name, command, count] of [
    ['an inserted column', { type: 'insertColumn', where: 'right' }, 3],
    ['a deleted column', { type: 'deleteColumn' }, 1],
  ] as const)
    for (const action of ['accept', 'reject'] as const) {
      test(`${name}, then ${action} the format`, async () => {
        const editor = open();
        select(editor, [0, 0]);
        run(editor, fill('FFEE00'));
        select(editor, [0, 1]);
        direct(editor, command);
        expect(await grid(editor)).toBe(saved(count, true));
        decide(editor, action, 'format');
        expect(await grid(editor)).toBe(saved(count, false));
      });

      test(`${name} as a suggestion, then ${action} it before and after the format`, async () => {
        const results: string[] = [];
        for (const order of [
          ['structural', 'format'],
          ['format', 'structural'],
        ] as const) {
          const editor = open();
          select(editor, [0, 0]);
          run(editor, fill('FFEE00'));
          select(editor, [0, 1]);
          run(editor, command);
          // A suggested deletion keeps the column until a decision.
          expect(await grid(editor)).toBe(saved(Math.max(2, count), true));
          for (const kind of order) decide(editor, action, kind);
          expect(cards(editor)).toHaveLength(0);
          results.push(await tableXml(editor));
        }
        expect(results[0]).not.toContain('Change');
        expect(results[0]).toBe(results[1]!);
        if (action === 'reject') expect(results[0]).toBe(await tableXml(open()));
      });
    }
});

test('the deletion of the only row with a format takes the record when it is accepted', async () => {
  const editor = open();
  select(editor, [0, 0]);
  run(editor, fill('FFEE00'));
  run(editor, { type: 'deleteRow' });
  decide(editor, 'accept', 'structural');
  expect(cards(editor)).toHaveLength(0);
  expect(await tableXml(editor)).not.toContain('Change');
});

test('only the table that holds the formatted cell gets a record', async () => {
  const inner = table(tr(tc('in1') + tc('in2')));
  const outer = table(tr(`<w:tc><w:tcPr>${WIDTH}</w:tcPr>${inner}${p('a1')}</w:tc>${tc('a2')}`));
  const editor = open(outer);
  select(editor, [0, 1]);
  run(editor, fill('FFEE00'));
  const xml = await tableXml(editor);
  expect(xml.match(/<w:tblGridChange /g)).toHaveLength(1);
  expect(xml.indexOf('<w:tblGridChange ')).toBeLessThan(xml.indexOf('in1'));
  decide(editor, 'reject', 'format');
  expect(await tableXml(editor)).toBe(await tableXml(open(outer)));
});

test('a table without a grid takes the format, and no grid', async () => {
  const editor = open(PLAIN.replace(/<w:tblGrid>.*?<\/w:tblGrid>/, ''));
  select(editor, [0, 0]);
  run(editor, fill('FFEE00'));
  expect(await tableXml(editor)).not.toContain('tblGrid');
  decide(editor, 'reject', 'format');
  expect(cards(editor)).toHaveLength(0);
});

test('a suggestion of another author about the table keeps its own records', async () => {
  const change = mark('tblPrChange', 'Other').replace('/>', '><w:tblPr/></w:tblPrChange>');
  const editor = open(
    PLAIN.replace('<w:tblPr/>', `<w:tblPr><w:tblW w:w="4000" w:type="dxa"/>${change}</w:tblPr>`)
  );
  select(editor, [0, 0]);
  run(editor, fill('FFEE00'));
  expect(await grid(editor)).toBe(saved(2, false));
});
