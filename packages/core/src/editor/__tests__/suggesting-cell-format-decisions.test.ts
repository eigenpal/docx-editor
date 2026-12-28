// A suggested cell format beside other changes of the same table. A record copies all the
// properties of a cell (`w:tcPrChange`, ECMA-376 Part 1 §17.13.5.36), its width, span and merge
// included, but the suggestion is only the formatting. A decision on another change, or a direct
// edit of the table's shape, leaves the suggestion as it is, and its rejection leaves the shape.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import type { EditorCommand } from '../../contracts/editor.ts';
import { reviewItemKey } from '../../store/index.ts';
import type { DocxEditorInstance } from '../docx-editor.ts';
import { tableColumnDividerResizeTargetFrom } from '../../layout/table-interaction-targets.ts';
import {
  cards,
  cells,
  decide,
  fill,
  mark,
  PLAIN,
  run,
  SAVED_WIDTH,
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

const ROWS = table(tr(tc('a1') + tc('a2')), tr(tc('b1') + tc('b2')), tr(tc('c1') + tc('c2')));
const YELLOW = 'w:fill="FFEE00"';
/** The cells that hold the suggested fill, and those that hold a record. */
async function suggested(editor: DocxEditorInstance) {
  const all = Object.entries(await cells(editor));
  return {
    filled: all.filter(([, pr]) => pr.includes(YELLOW)).map(([text]) => text),
    recorded: all.filter(([, pr]) => pr.includes('<w:tcPrChange ')).map(([text]) => text),
  };
}

describe('a decision on another change leaves the format pending', () => {
  for (const action of ['accept', 'reject'] as const)
    test(`${action} the deletion of one filled row`, async () => {
      const editor = open(ROWS);
      const original = await cells(editor);
      select(editor, [0, 0], [2, 0]);
      run(editor, fill('FFEE00'));
      select(editor, [1, 0]);
      run(editor, { type: 'deleteRow' });
      decide(editor, action, 'structural');
      const left = action === 'accept' ? ['a', 'c'] : ['a', 'b', 'c'];
      expect(await suggested(editor)).toEqual({
        filled: left.map((row) => `${row}1`),
        recorded: left.flatMap((row) => [`${row}1`, `${row}2`]),
      });
      decide(editor, 'reject', 'format');
      const { b1, b2, ...others } = original;
      expect(await cells(editor)).toEqual(action === 'accept' ? others : { b1, b2, ...others });
    });

  for (const action of ['accept', 'reject'] as const)
    test(`${action} a column that the fill crosses`, async () => {
      const editor = open(ROWS);
      select(editor, [0, 0]);
      run(editor, { type: 'insertColumn', where: 'right' });
      select(editor, [2, 0], [2, 1]);
      run(editor, fill('FFEE00'));
      decide(editor, action, 'structural');
      // The cell of the column has no text. It goes with a rejection.
      const left = action === 'accept' ? ['', 'c1'] : ['c1'];
      expect(await suggested(editor)).toEqual({ filled: left, recorded: [...left, 'c2'] });
      decide(editor, 'reject', 'format');
      expect(await tableXml(editor)).not.toContain(YELLOW);
      expect(cards(editor)).toHaveLength(0);
    });

  test('a rejection of the format leaves a deleted row suggested', async () => {
    const editor = open(ROWS);
    select(editor, [0, 0], [2, 0]);
    run(editor, fill('FFEE00'));
    select(editor, [1, 0]);
    run(editor, { type: 'deleteRow' });
    decide(editor, 'reject', 'format');
    expect(await suggested(editor)).toEqual({ filled: [], recorded: [] });
    expect((await tableXml(editor)).match(/<w:trPr><w:del /g)).toHaveLength(1);
  });

  test('a fill below a deleted merge head', async () => {
    const merge = (value: string) => `${WIDTH}<w:vMerge w:val="${value}"/>`;
    const rows = (count: number) =>
      table(
        tr(tc('a1', merge('restart')) + tc('a2'), mark('del', 'Bob')),
        ...['b', 'c']
          .slice(0, count)
          .map((row) => tr(tc(`${row}1`, merge('continue')) + tc(`${row}2`)))
      );
    for (const [count, marker] of [
      [1, ''],
      [2, '<w:vMerge w:val="restart"/>'],
    ] as const) {
      const editor = open(rows(count));
      select(editor, [1, 1]);
      run(editor, fill('FFEE00'));
      decide(editor, 'accept', 'structural');
      expect(await suggested(editor)).toEqual({ filled: ['b2'], recorded: ['b1', 'b2'] });
      decide(editor, 'reject', 'format');
      // The rejection takes the fill back, not the merge that the deletion ended.
      expect((await cells(editor)).b1).toBe(SAVED_WIDTH + marker);
      expect((await cells(editor)).b2).toBe(SAVED_WIDTH);
    }
  });
});

test('rejecting the format and a column together gives what two decisions give', async () => {
  const wide = '<w:tcW w:w="4000" w:type="dxa"/><w:gridSpan w:val="2"/>';
  const body = table(
    tr(tc('a1') + tc('a2', WIDTH + mark('cellIns', 'Other'))),
    tr(tc('below', wide))
  );
  const reject = async (decideAll: (editor: DocxEditorInstance) => void) => {
    const editor = open(body);
    select(editor, [0, 0]);
    run(editor, fill('FFEE00'));
    decideAll(editor);
    expect(cards(editor)).toHaveLength(0);
    return tableXml(editor);
  };
  const apart = await reject((editor) => {
    decide(editor, 'reject', 'format');
    decide(editor, 'reject', 'structural');
  });
  // The cell gets the space of the rejected column, which the row below still spans.
  expect(apart.match(/<w:tcW [^>]*w:w="4000"\/>/g)).toHaveLength(2);
  expect(await reject((editor) => run(editor, { type: 'rejectAllRevisions' }))).toEqual(apart);
});

describe('one card holds all the format records of a row', () => {
  const FILLED = `${WIDTH}${SHD}`;
  const row = (name: string) => tr(tc(`${name}1`, FILLED) + tc(`${name}2`, FILLED));
  const setups: readonly [string, (editor: DocxEditorInstance) => void][] = [
    [
      'another author formats a cell of the middle row',
      (editor) => {
        editor.setAuthor('Other');
        select(editor, [1, 1]);
        run(editor, fill('00FF00'));
        editor.setAuthor('Writer');
        select(editor, [0, 0], [2, 0]);
        run(editor, fill('FFEE00'));
      },
    ],
    [
      'a suggested row divides the rows',
      (editor) => {
        select(editor, [0, 0], [1, 0]);
        run(editor, fill('FFEE00'));
        select(editor, [0, 0]);
        run(editor, { type: 'insertRow', where: 'below' });
        select(editor, [2, 1]);
        run(editor, { type: 'setTableCellVerticalAlignment', alignment: 'center' });
      },
    ],
  ];
  for (const [name, setup] of setups)
    // Accept one card and reject the others, for each card: no cell loses its own properties.
    test(name, async () => {
      const original = await cells(open(table(row('a'), row('b'), row('c'))));
      for (let accepted = 0; accepted < 3; accepted += 1) {
        const editor = open(table(row('a'), row('b'), row('c')));
        setup(editor);
        const proposed = await cells(editor);
        const kept = new Set<string>();
        for (let index = 0; cards(editor).length > 0; index += 1) {
          const before = await cells(editor);
          const key = reviewItemKey(cards(editor)[0]!);
          const decided =
            index === accepted ? editor.acceptReviewItem(key) : editor.rejectReviewItem(key);
          expect(decided).toMatchObject({ ok: true });
          if (index !== accepted) continue;
          for (const [text, properties] of Object.entries(await cells(editor)))
            if (properties !== before[text]) kept.add(text);
        }
        const decided = Object.entries(await cells(editor)).filter(([text]) => text in original);
        expect(decided).toHaveLength(6);
        for (const [text, properties] of decided)
          expect([text, properties]).toEqual([
            text,
            kept.has(text)
              ? proposed[text]!.replace(/<w:tcPrChange .*?<\/w:tcPrChange>/gs, '')
              : original[text]!,
          ]);
      }
    });
});

describe('a direct change of the shape stays when the format is rejected', () => {
  const shape = async (editor: DocxEditorInstance) =>
    (await tableXml(editor))
      .replace(/<w:tcPrChange .*?<\/w:tcPrChange>/gs, '')
      .match(/<w:tr\b|<w:tc>|<w:(?:tcW|gridSpan|vMerge)\b[^>]*>/g)!;
  const merge = (value: string) => `${WIDTH}<w:vMerge w:val="${value}"/>`;
  const MERGED = table(
    tr(tc('a1', merge('restart')) + tc('a2')),
    tr(tc('b1', merge('continue')) + tc('b2')),
    tr(tc('c1', merge('continue')) + tc('c2'))
  );
  const direct =
    (command: EditorCommand, column = 0) =>
    (editor: DocxEditorInstance) => {
      select(editor, [0, column]);
      run(editor, command);
    };
  const divider = (editor: DocxEditorInstance) => {
    const surface = editor.surface!;
    const fragment = surface.layout().pages[0]!.fragments.find((block) => block.kind === 'table')!;
    if (fragment.kind !== 'table') throw new Error('no table');
    const row = fragment.rows[0]!;
    const target = tableColumnDividerResizeTargetFrom(
      surface.layout().revision,
      { table: fragment, row, rowIndex: 0 },
      row.cells[0]!.gridColumnId!,
      row.cells[1]!.gridColumnId!
    )!;
    run(editor, {
      type: 'commitTableColumnDividerResize',
      target,
      leftWidthTwips: 1200,
      rightWidthTwips: 2800,
    });
  };
  const cases: readonly [string, string, (editor: DocxEditorInstance) => void][] = [
    ['a column width', ROWS, divider],
    ['a cell split above', ROWS, direct({ type: 'splitCell', rows: 1, cols: 2 })],
    ['a deleted column', ROWS, direct({ type: 'deleteColumn' }, 1)],
    ['the deleted row of a merge head', MERGED, direct({ type: 'deleteRow' }, 1)],
  ];
  for (const [name, body, edit] of cases)
    test(name, async () => {
      const editor = open(body);
      const former = await shape(editor);
      select(editor, [1, 1], [2, 1]);
      run(editor, fill('FFEE00'));
      editor.surface!.setEditingMode('edit');
      edit(editor);
      const changed = await shape(editor);
      expect(changed).not.toEqual(former);
      expect((await tableXml(editor)).match(/<w:tcPrChange /g)!.length).toBeGreaterThan(1);
      decide(editor, 'reject', 'format');
      expect(await shape(editor)).toEqual(changed);
      expect(await tableXml(editor)).not.toContain(YELLOW);
    });
});

describe('a direct edit beside the suggestion stays when the format is rejected', () => {
  const live = async (editor: DocxEditorInstance) =>
    Object.fromEntries(
      Object.entries(await cells(editor)).map(([text, properties]) => [
        text,
        properties.replace(/<w:tcPrChange .*?<\/w:tcPrChange>/gs, ''),
      ])
    );
  const BLUE = 'w:fill="3366FF"';
  const formats: readonly [string, EditorCommand, string][] = [
    ['a fill', fill('3366FF'), BLUE],
    [
      'a vertical alignment',
      { type: 'setTableCellVerticalAlignment', alignment: 'center' },
      '<w:vAlign ',
    ],
    ['no borders', { type: 'setTableBorders', scope: 'none', target: 'all' }, '<w:tcBorders>'],
  ];
  for (const [name, command, written] of formats)
    test(`${name} on the cell beside it`, async () => {
      const editor = open();
      select(editor, [0, 0]);
      run(editor, fill('FFEE00'));
      editor.surface!.setEditingMode('edit');
      select(editor, [0, 1]);
      run(editor, command);
      const { a2 } = await live(editor);
      expect(a2).toContain(written);
      decide(editor, 'reject', 'format');
      expect((await cells(editor)).a2).toBe(a2!);
      expect((await cells(editor)).a1).not.toContain(YELLOW);
      expect(cards(editor)).toHaveLength(0);
    });

  test('another property of the same cell stays, and the suggested one goes', async () => {
    const editor = open();
    select(editor, [0, 0]);
    run(editor, fill('FFEE00'));
    editor.surface!.setEditingMode('edit');
    select(editor, [0, 0]);
    run(editor, { type: 'setTableCellVerticalAlignment', alignment: 'center' });
    decide(editor, 'reject', 'format');
    expect((await cells(editor)).a1).toBe(`${SAVED_WIDTH}<w:vAlign w:val="center"/>`);
  });

  const BARE = table(tr(tc('a1', '') + tc('a2', '')));
  const SPANNED = table(
    `<w:tr>${tc('top', '<w:tcW w:w="4000" w:type="dxa"/><w:gridSpan w:val="2"/>')}</w:tr>`,
    tr(tc('a1') + tc('a2'))
  );
  for (const [shape, body, row] of [
    ['plain table', PLAIN, 0],
    ['table with no cell properties', BARE, 0],
    ['table with a merged cell', SPANNED, 1],
  ] as const)
    for (const [mode, filled] of [
      ['edit', 0],
      ['suggest', 0],
      // The new cells take over the suggested fill of the cell beside them.
      ['suggest', 1],
    ] as const)
      test(`a column inserted in a ${shape} (${mode}, ${filled})`, async () => {
        const editor = open(body);
        select(editor, [row, filled]);
        run(editor, fill('FFEE00'));
        editor.surface!.setEditingMode(mode);
        select(editor, [row, 1]);
        run(editor, { type: 'insertColumn', where: 'right' });
        select(editor, [row, 2]);
        run(editor, fill('3366FF'));
        decide(editor, 'reject', 'format');
        if (mode === 'suggest') decide(editor, 'accept', 'structural');
        const xml = await tableXml(editor);
        const inserted = xml.split('</w:tr>')[row]!.split('</w:tc>')[2]!;
        if (body !== BARE) expect(inserted).toContain(`${SAVED_WIDTH}<w:shd `);
        expect(inserted).toContain(BLUE);
        expect(xml).not.toContain(YELLOW);
        expect(xml).not.toContain('Change');
      });
});
