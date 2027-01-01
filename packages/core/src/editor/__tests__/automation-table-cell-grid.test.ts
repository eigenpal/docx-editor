// `getTableCellProperties` places a cell on its table's grid without a selection. The answer
// is checked against the layout of the same document, which `getTableCellSelection()` reads.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { createBrowserAutomationHost } from '../automation-host.ts';
import type { BlockFragmentRecord } from '../../layout/semantic-records.ts';
import type {
  AutomationHandle,
  AutomationHost,
  AutomationOperation,
} from '../../automation/index.ts';
import { docx, open, p, roots, sdt } from '../../automation/__tests__/support/protocol.ts';

const editors: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

const tc = (text: string, tcPr = '', content = p(text)) =>
  `<w:tc><w:tcPr><w:tcW w:w="1000" w:type="dxa"/>${tcPr}</w:tcPr>${content}</w:tc>`;
const tr = (trPr: string, ...cells: string[]) =>
  `<w:tr>${trPr && `<w:trPr>${trPr}</w:trPr>`}${cells.join('')}</w:tr>`;
const tbl = (columns: number, rows: string, tblPr = '') =>
  `<w:tbl><w:tblPr>${tblPr}<w:tblW w:w="${columns * 1000}" w:type="dxa"/></w:tblPr><w:tblGrid>` +
  '<w:gridCol w:w="1000"/>'.repeat(columns) +
  `</w:tblGrid>${rows}</w:tbl>`;
const before = (value: number | string) => `<w:gridBefore w:val="${value}"/>`;
const after = (value: number) => `<w:gridAfter w:val="${value}"/>`;
const span = (value: number) => `<w:gridSpan w:val="${value}"/>`;
const tracked = (name: string) =>
  `<w:${name} w:id="7" w:author="Ada" w:date="2026-01-01T00:00:00Z"/>`;

function ask(host: AutomationHost, operation: AutomationOperation) {
  const result = host.execute({ operations: [operation] }).results[0];
  if (result?.status !== 'ok') throw new Error(JSON.stringify(result));
  return result.value;
}
function handles(host: AutomationHost, operation: AutomationOperation) {
  const value = ask(host, operation);
  if (value.kind !== 'handles') throw new Error(value.kind);
  return value.handles;
}
/** `[text, gridColumn, gridSpan]` of each cell the protocol lists, by row. */
function places(host: AutomationHost, body: AutomationHandle = roots(host).body) {
  const [table] = handles(host, { op: 'getTables', scope: { body } });
  return handles(host, { op: 'getTableRows', table: table! }).map((row) =>
    handles(host, { op: 'getTableCells', row }).map((cell) => {
      const value = ask(host, { op: 'getTableCellProperties', cell });
      if (value.kind !== 'tableCell') throw new Error(value.kind);
      return [value.cell.value, value.cell.gridColumn, value.cell.gridSpan];
    })
  );
}
function mount(body: string): DocxEditorInstance {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: docx(body + '<w:p/>'),
  });
  if (!editor.surface) throw new Error('surface failed to mount');
  editors.push(editor);
  return editor;
}
/** The same triples from the painted table, in stored cell order. */
function laidOut(editor: DocxEditorInstance) {
  const text = (blocks: readonly BlockFragmentRecord[]): string =>
    blocks
      .flatMap((block) =>
        block.kind === 'paragraph'
          ? block.lines.map((line) => line.spans.map((item) => item.text).join(''))
          : []
      )
      .join('');
  const table = editor.surface!.layout().pages[0]!.fragments.find((item) => item.kind === 'table');
  if (table?.kind !== 'table') throw new Error('no table');
  return table.rows.map((row) =>
    row.cells.map((cell) => [
      text(cell.blocks),
      cell.logicalGridColumn ?? cell.gridColumn,
      cell.gridSpan,
    ])
  );
}

const REPORTED = tbl(
  3,
  tr('', tc('A'), tc('B'), tc('C')) +
    tr(`${before(1)}<w:wBefore w:w="1000" w:type="dxa"/>`, tc('D'), tc('E')) +
    tr('', tc('G'), tc('H'), tc('I'))
);

describe('the grid place of a table cell', () => {
  test('counts the grid columns a row skips, as the cell selection does', () => {
    const editor = mount(REPORTED);
    const host = createBrowserAutomationHost(editor);
    const read = places(host);
    expect(read[1]).toEqual([
      ['D', 1, 1],
      ['E', 2, 1],
    ]);
    expect(editor.getTableCellSelection()).toBeNull();
    for (const [text, column] of read.flat()) {
      const [match] = editor.findMatches(String(text));
      expect(editor.selectMatch(match!).ok).toBe(true);
      expect(editor.getSelectedTable()?.cell?.column).toBe(Number(column));
      expect(editor.exec({ type: 'selectTableRegion', region: 'cell' }).ok).toBe(true);
      expect(editor.getTableCellSelection()?.columns.from).toBe(Number(column));
    }
  });

  const cases: Record<string, { body: string; expected: unknown[][][] }> = {
    'a span and a trailing skip': {
      body: tbl(
        5,
        tr('', ...['A', 'B', 'C', 'D', 'E'].map((text) => tc(text))) +
          tr(before(1) + after(1), tc('F', span(2)), tc('G'))
      ),
      expected: [
        ['A', 'B', 'C', 'D', 'E'].map((text, index) => [text, index, 1]),
        [
          ['F', 1, 2],
          ['G', 3, 1],
        ],
      ],
    },
    'leading columns that no row reaches': {
      body: tbl(4, tr(before(1), tc('A'), tc('B'), tc('C')) + tr(before(2), tc('D'), tc('E'))),
      expected: [
        [
          ['A', 0, 1],
          ['B', 1, 1],
          ['C', 2, 1],
        ],
        [
          ['D', 1, 1],
          ['E', 2, 1],
        ],
      ],
    },
    'a vertical merge past a skipped column': {
      body: tbl(
        3,
        tr('', tc('A'), tc('B', '<w:vMerge w:val="restart"/>'), tc('C')) +
          tr(before(1), tc('', '<w:vMerge/>'), tc('E'))
      ),
      expected: [
        [
          ['A', 0, 1],
          ['B', 1, 1],
          ['C', 2, 1],
        ],
        [
          ['', 1, 1],
          ['E', 2, 1],
        ],
      ],
    },
    'a right-to-left table': {
      body: tbl(
        3,
        tr('', tc('A'), tc('B'), tc('C')) + tr(before(1), tc('D'), tc('E')),
        '<w:bidiVisual/>'
      ),
      expected: [
        [
          ['A', 0, 1],
          ['B', 1, 1],
          ['C', 2, 1],
        ],
        [
          ['D', 1, 1],
          ['E', 2, 1],
        ],
      ],
    },
    'a row past the column limit': {
      body: tbl(2, tr('', tc('A'), tc('B')) + tr(before(9999999), tc('C'), tc('D', span(9999999)))),
      expected: [
        [
          ['A', 0, 1],
          ['B', 1, 1],
        ],
        [
          ['C', 1023, 1],
          ['D', 1023, 1],
        ],
      ],
    },
    'an unreadable skip': {
      body: tbl(2, tr('', tc('A'), tc('B')) + tr(before('-1'), tc('C'), tc('D'))),
      expected: [
        [
          ['A', 0, 1],
          ['B', 1, 1],
        ],
        [
          ['C', 0, 1],
          ['D', 1, 1],
        ],
      ],
    },
  };
  for (const [name, { body, expected }] of Object.entries(cases))
    test(`agrees with layout for ${name}`, () => {
      const editor = mount(body);
      expect(places(createBrowserAutomationHost(editor))).toEqual(expected);
      expect(laidOut(editor)).toEqual(expected);
      expect(places(open(docx(body)))).toEqual(expected);
    });

  test('counts a right-to-left table from the right, and its cell selection from the left', () => {
    const editor = mount(
      tbl(3, tr('', tc('A'), tc('B'), tc('C')) + tr(before(1), tc('D')), '<w:bidiVisual/>')
    );
    expect(places(createBrowserAutomationHost(editor))[0]![0]).toEqual(['A', 0, 1]);
    expect(editor.selectMatch(editor.findMatches('A')[0]!).ok).toBe(true);
    expect(editor.getSelectedTable()?.cell?.column).toBe(0);
    expect(editor.exec({ type: 'selectTableRegion', region: 'cell' }).ok).toBe(true);
    expect(editor.getTableCellSelection()?.columns.from).toBe(2);
  });

  test('the protocol and layout include wrapped cells and rows at the same positions', () => {
    const xml = (content: string) => `<w:customXml w:element="hours">${content}</w:customXml>`;
    const expected = [
      [
        ['A', 0, 1],
        ['B', 1, 1],
        ['C', 2, 1],
        ['D', 3, 1],
      ],
      [
        ['E', 1, 2],
        ['F', 3, 1],
      ],
    ];
    for (const wrap of [sdt, xml, (content: string) => xml(sdt(content))]) {
      const body = tbl(
        4,
        wrap(tr('', tc('A'), tc('B'), tc('C'), tc('D'))) +
          tr(before(1), wrap(tc('E', span(2))), tc('F'))
      );
      const editor = mount(body);
      expect(places(createBrowserAutomationHost(editor))).toEqual(expected);
      expect(places(open(docx(body)))).toEqual(expected);
      expect(laidOut(editor)).toEqual(expected);
    }
  });

  test('keeps tracked rows and cells in place', () => {
    const body = tbl(
      3,
      tr(tracked('del'), tc('A'), tc('B'), tc('C')) +
        tr(before(1), tc('D', tracked('cellDel')), tc('E', tracked('cellIns'))) +
        tr(before(1) + tracked('ins'), tc('F'), tc('G'))
    );
    const rows = (...names: string[]) => names.map((text, index) => [text, index + 1, 1]);
    const read = places(open(docx(body)));
    expect(read[0]!.map((cell) => cell[1])).toEqual([0, 1, 2]);
    expect(read.slice(1)).toEqual([rows('D', 'E'), rows('F', 'G')]);
  });

  test('places the cells of a hidden row that takes no space', () => {
    const hidden = '<w:p><w:pPr><w:rPr><w:vanish/></w:rPr></w:pPr></w:p>';
    const body = tbl(
      3,
      tr(before(1), tc('A'), tc('B')) + tr(`${before(2)}<w:hidden/>`, tc('', '', hidden))
    );
    const editor = mount(body);
    const read = places(createBrowserAutomationHost(editor));
    expect(read).toEqual([
      [
        ['A', 1, 1],
        ['B', 2, 1],
      ],
      [['', 2, 1]],
    ]);
    expect(laidOut(editor)).toEqual([read[0]!]);
  });

  test('places a nested table on its own grid', () => {
    const inner = tbl(2, tr('', tc('X'), tc('Y')) + tr(before(1), tc('Z')));
    const host = open(docx(tbl(2, tr(before(1), tc('', '', inner + '<w:p/>')) + tr('', tc('A')))));
    const [table] = handles(host, { op: 'getTables', scope: { body: roots(host).body } });
    const outer = ask(host, { op: 'getTableCell', table: table!, rowIndex: 0, cellIndex: 0 });
    if (outer.kind !== 'handle') throw new Error(outer.kind);
    expect(ask(host, { op: 'getTableCellProperties', cell: outer.handle })).toMatchObject({
      cell: { gridColumn: 1 },
    });
    const nested = ask(host, { op: 'getTableCellBody', cell: outer.handle });
    if (nested.kind !== 'handle') throw new Error(nested.kind);
    expect(places(host, nested.handle)[1]).toEqual([['Z', 1, 1]]);
  });

  test('follows a row insertion, its undo, and its redo', () => {
    const editor = mount(REPORTED);
    const host = createBrowserAutomationHost(editor);
    const original = places(host);
    const [table] = handles(host, { op: 'getTables', scope: { body: roots(host).body } });
    const row = handles(host, { op: 'getTableRows', table: table! })[0]!;
    const added = host.execute({
      operations: [{ op: 'insertTableRows', row, location: 'after', count: 1 }],
    });
    if (!added.ok) throw new Error(JSON.stringify(added.results));
    const edited = places(host);
    expect(edited).toHaveLength(4);
    expect(edited[2]).toEqual(original[1]!);
    expect(edited[1]!.map((cell) => cell[1])).toEqual(laidOut(editor)[1]!.map((cell) => cell[1]!));
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(places(host)).toEqual(original);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(places(host)).toEqual(edited);
  });
});
