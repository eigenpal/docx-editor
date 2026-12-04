// Plain text pasted over a cell rectangle (ECMA-376 Part 1, 17.4.65 tc, 17.4.37 tbl) is a grid:
// lines are rows and tabs are columns. The grid fills the rectangle from its first cell, repeats
// when the rectangle is larger, and is cut off when the rectangle is smaller.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { paragraphTextOf } from '../../store/store/tree-ops.ts';
import { serializeOoxmlPart } from '../../store/package/ooxml-serialize.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { docx, selectCellRectangle } from './paginated-surface-fixtures.ts';

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const tc = (content: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${content}</w:tc>`;
const TABLE =
  '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
  `<w:tr>${tc(p('A1') + p('A1b'))}${tc(p('B1'))}</w:tr>` +
  `<w:tr>${tc(p('A2'))}${tc(p('B2') + p('B2b'))}</w:tr>` +
  '</w:tbl>';
const BODY = p('Before') + TABLE + p('After');
const ORIGINAL = [
  [['A1', 'A1b'], ['B1']],
  [['A2'], ['B2', 'B2b']],
];

function mount(options: { author?: string } = {}): PaginatedSurface {
  const container = document.createElement('div');
  const result = mountPaginatedSurface(container, docx(BODY), { scale: 1, ...options });
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  return result.surface;
}

/** Each cell's paragraph texts, row by row. */
function cells(surface: PaginatedSurface): string[][][] {
  const part = surface.session.part();
  const table = surface
    .layout()
    .pages.flatMap((page) => page.fragments)
    .find((fragment) => fragment.kind === 'table');
  if (!table || table.kind !== 'table') throw new Error('no table');
  return table.rows.map((row) =>
    row.cells.map((cell) =>
      cell.blocks.flatMap((block) =>
        block.kind === 'paragraph' ? [paragraphTextOf(part, block.paragraphId)] : []
      )
    )
  );
}

function pasteOverAll(surface: PaginatedSurface, text: string): void {
  selectCellRectangle(surface, { row: 0, column: 0 }, { row: 1, column: 1 });
  surface.insertPlainText(text);
  expect(surface.state().lastRejection).toBeNull();
}

describe('plain paste over a cell rectangle', () => {
  test('one line goes into every selected cell, and one undo step restores them', () => {
    const surface = mount();
    pasteOverAll(surface, 'PS');
    expect(cells(surface)).toEqual([
      [['PS'], ['PS']],
      [['PS'], ['PS']],
    ]);
    surface.undo();
    expect(cells(surface)).toEqual(ORIGINAL);
  });

  test('the caret goes to the start of the first cell', () => {
    const surface = mount();
    pasteOverAll(surface, 'PS');
    expect(surface.state().cellSelection).toBeNull();
    surface.type('MK');
    expect(cells(surface)[0]).toEqual([['MKPS'], ['PS']]);
  });

  test('a final line break adds no row', () => {
    const surface = mount();
    pasteOverAll(surface, 'PS\r\n');
    expect(cells(surface)).toEqual([
      [['PS'], ['PS']],
      [['PS'], ['PS']],
    ]);
  });

  test('lines fill the rows and repeat in each column', () => {
    const surface = mount();
    pasteOverAll(surface, 'L1\nL2');
    expect(cells(surface)).toEqual([
      [['L1'], ['L1']],
      [['L2'], ['L2']],
    ]);
  });

  test('tabs fill the columns and repeat in each row', () => {
    const surface = mount();
    pasteOverAll(surface, 'a\tb');
    expect(cells(surface)).toEqual([
      [['a'], ['b']],
      [['a'], ['b']],
    ]);
  });

  test('a grid of the same size fills one cell each', () => {
    const surface = mount();
    pasteOverAll(surface, 'a\tb\nc\td');
    expect(cells(surface)).toEqual([
      [['a'], ['b']],
      [['c'], ['d']],
    ]);
  });

  test('a larger grid is cut off at the rectangle', () => {
    const surface = mount();
    pasteOverAll(surface, 'a\tb\tc\nd\te\tf\ng\th\ti');
    expect(cells(surface)).toEqual([
      [['a'], ['b']],
      [['d'], ['e']],
    ]);
  });

  test('cells outside a column selection keep their content', () => {
    const surface = mount();
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 1, column: 0 });
    surface.insertPlainText('a\tb\nc\td');
    expect(cells(surface)).toEqual([
      [['a'], ['B1']],
      [['c'], ['B2', 'B2b']],
    ]);
  });

  test('a selection dragged from the last cell fills the same cells', () => {
    const surface = mount();
    selectCellRectangle(surface, { row: 1, column: 1 }, { row: 0, column: 0 });
    surface.insertPlainText('a\tb\nc\td');
    expect(cells(surface)).toEqual([
      [['a'], ['b']],
      [['c'], ['d']],
    ]);
  });

  test('an empty paste changes nothing', () => {
    const surface = mount();
    pasteOverAll(surface, '');
    expect(cells(surface)).toEqual(ORIGINAL);
  });

  test('suggesting mode strikes each cell and proposes the text after the strike', () => {
    const surface = mount({ author: 'Reviewer' });
    surface.setEditingMode('suggest');
    pasteOverAll(surface, 'PS');
    expect(cells(surface)).toEqual([
      [['A1', 'A1bPS'], ['B1PS']],
      [['A2PS'], ['B2', 'B2bPS']],
    ]);
    const xml = serializeOoxmlPart(surface.session.part());
    expect(xml.match(/<w:ins /g)?.length).toBe(4);
    expect(xml).toContain('<w:delText>A1</w:delText>');
    expect(xml).toContain('<w:delText>B2b</w:delText>');
    surface.undo();
    expect(cells(surface)).toEqual(ORIGINAL);
    expect(serializeOoxmlPart(surface.session.part())).not.toContain('<w:ins ');
  });
});

describe('plain paste over a right-to-left table', () => {
  test('the first column of the grid goes into the first cell of each row', () => {
    const rtl =
      '<w:tbl><w:tblPr><w:bidiVisual/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
      `<w:tr>${tc(p('R1'))}${tc(p('L1'))}</w:tr><w:tr>${tc(p('R2'))}${tc(p('L2'))}</w:tr></w:tbl>`;
    const container = document.createElement('div');
    const result = mountPaginatedSurface(container, docx(p('Before') + rtl), { scale: 1 });
    if (!result.ok) throw new Error(result.reason);
    const surface = result.surface;
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 1, column: 1 });
    surface.insertPlainText('a\tb\nc\td');
    // Paragraphs in document order: the first `w:tc` of each row is the rightmost cell.
    expect(
      surface.session.paragraphIds().map((id) => paragraphTextOf(surface.session.part(), id))
    ).toEqual(['Before', 'a', 'b', 'c', 'd', '']);
  });
});

// Rich text follows the grid rule with paragraphs as rows, and each cell keeps the run
// formatting (`rPr`, §17.3.2.28) of the pasted runs.
describe('rich paste over a cell rectangle', () => {
  /** The `w:tc` elements of the first table, in document order. */
  const cellXml = (surface: PaginatedSurface) => {
    const xml = serializeOoxmlPart(surface.session.part());
    const table = xml.slice(xml.indexOf('<w:tbl>'), xml.indexOf('</w:tbl>'));
    return [...table.matchAll(/<w:tc>([\s\S]*?)<\/w:tc>/g)].map((match) => match[1]!);
  };

  test('one paragraph fills every cell and keeps its run formatting', () => {
    const surface = mount();
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 1, column: 1 });
    expect(surface.pasteRich('RB plain', '<p><b>RB</b> plain</p>')).toBe(true);
    expect(cells(surface)).toEqual([
      [['RB plain'], ['RB plain']],
      [['RB plain'], ['RB plain']],
    ]);
    for (const xml of cellXml(surface)) {
      expect(xml).toMatch(/<w:b\/>[\s\S]*<w:t>RB<\/w:t>/);
      expect(xml.split('<w:p>').length + xml.split('<w:p ').length - 2).toBe(1);
    }
    expect(surface.state().lastRejection).toBeNull();
  });

  test('paragraphs fill the rows, and one undo step restores every cell', () => {
    const surface = mount();
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 1, column: 1 });
    expect(surface.pasteRich('P1\nP2', '<p><b>P1</b></p><p><i>P2</i></p>')).toBe(true);
    expect(cells(surface)).toEqual([
      [['P1'], ['P1']],
      [['P2'], ['P2']],
    ]);
    const xml = cellXml(surface);
    expect(xml[0]).toContain('<w:b/>');
    expect(xml[3]).toContain('<w:i/>');
    surface.undo();
    expect(cells(surface)).toEqual(ORIGINAL);
  });

  test('the caret goes to the start of the first cell', () => {
    const surface = mount();
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 1, column: 1 });
    surface.pasteRich('RB', '<p><b>RB</b></p>');
    surface.type('MK');
    expect(cells(surface)[0]).toEqual([['MKRB'], ['RB']]);
  });

  test('suggesting mode strikes each cell and proposes the formatted text after the strike', () => {
    const surface = mount({ author: 'Reviewer' });
    surface.setEditingMode('suggest');
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 1, column: 1 });
    expect(surface.pasteRich('RB', '<p><b>RB</b></p>')).toBe(true);
    expect(cells(surface)).toEqual([
      [['A1', 'A1bRB'], ['B1RB']],
      [['A2RB'], ['B2', 'B2bRB']],
    ]);
    const xml = serializeOoxmlPart(surface.session.part());
    expect(xml).toContain('<w:delText>A1</w:delText>');
    expect(xml.match(/<w:ins /g)?.length).toBeGreaterThanOrEqual(4);
    surface.undo();
    expect(cells(surface)).toEqual(ORIGINAL);
  });

  test('content with a bookmark pastes as text, so no cell repeats its id', () => {
    const surface = mount();
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 1, column: 1 });
    surface.pasteRich('BM', '<p><a name="mark"></a><b>BM</b></p>');
    expect(cells(surface)).toEqual([
      [['BM'], ['BM']],
      [['BM'], ['BM']],
    ]);
    const xml = serializeOoxmlPart(surface.session.part());
    expect(xml).not.toContain('<w:bookmarkStart');
    expect(xml).not.toContain('<w:b/>');
  });

  test('a pasted table keeps the plain grid rule for now', () => {
    const surface = mount();
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 1, column: 1 });
    surface.pasteRich(
      'ga\tgb\ngc\tgd',
      '<table><tr><td>ga</td><td>gb</td></tr><tr><td>gc</td><td>gd</td></tr></table>'
    );
    expect(cells(surface)).toEqual([
      [['ga'], ['gb']],
      [['gc'], ['gd']],
    ]);
  });
});
