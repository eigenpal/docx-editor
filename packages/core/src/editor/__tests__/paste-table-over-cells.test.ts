// A table pasted over a cell rectangle (`w:tbl`, CT_Tbl, ECMA-376 Part 1 §17.4.37; `w:tc`,
// CT_Tc, §17.4.65) fills it cell by cell: each selected cell takes the paragraphs and run
// formatting (`rPr`, §17.3.2.28) of the source cell at the same place, repeating when the
// rectangle is larger. The cell keeps its own cell properties and the mark of its last
// paragraph, and the rectangle stays selected.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { paragraphTextOf } from '../../store/store/tree-ops.ts';
import { serializeOoxmlPart } from '../../store/package/ooxml-serialize.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { docx, selectCellRectangle } from './paginated-surface-fixtures.ts';

const p = (text: string, pPr = '') =>
  `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}<w:r><w:rPr><w:sz w:val="20"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
const tc = (content: string, tcPr = '') =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${tcPr}</w:tcPr>${content}</w:tc>`;
const SHADE = '<w:shd w:val="clear" w:color="auto" w:fill="00B0F0"/>';
// A 3x3 table, so a 2x2 block is a partial rectangle, not whole rows. A1 is right aligned and
// B2 is shaded: both stay with the target cell.
const TABLE =
  '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
  `<w:tr>${tc(p('A1', '<w:jc w:val="right"/>'))}${tc(p('B1'))}${tc(p('C1'))}</w:tr>` +
  `<w:tr>${tc(p('A2') + p('A2b'))}${tc(p('B2'), SHADE)}${tc(p('C2'))}</w:tr>` +
  `<w:tr>${tc(p('A3'))}${tc(p('B3'))}${tc(p('C3'))}</w:tr>` +
  '</w:tbl>';
const BODY = `<w:p><w:r><w:t>Before</w:t></w:r></w:p>${TABLE}<w:p><w:r><w:t>After</w:t></w:r></w:p>`;
const ORIGINAL = [
  [['A1'], ['B1'], ['C1']],
  [['A2', 'A2b'], ['B2'], ['C2']],
  [['A3'], ['B3'], ['C3']],
];
const SOURCE_HTML =
  '<table><tr><td><b>SB</b></td><td><i>SI</i></td></tr>' +
  '<tr><td><p><u>P1</u></p><p>P2</p></td><td><s>SC</s></td></tr></table>';
const SOURCE_TEXT = 'SB\tSI\nP1 P2\tSC';

function mount(options: { author?: string } = {}): PaginatedSurface {
  const container = document.createElement('div');
  const result = mountPaginatedSurface(container, docx(BODY), { scale: 1, ...options });
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  return result.surface;
}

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

/** The `w:tc` elements of the first table, in document order. */
function cellXml(surface: PaginatedSurface): string[] {
  const xml = serializeOoxmlPart(surface.session.part());
  const table = xml.slice(xml.indexOf('<w:tbl>'), xml.indexOf('</w:tbl>'));
  return [...table.matchAll(/<w:tc>([\s\S]*?)<\/w:tc>/g)].map((match) => match[1]!);
}

function pasteOverBlock(surface: PaginatedSurface, html = SOURCE_HTML, text = SOURCE_TEXT): void {
  selectCellRectangle(surface, { row: 0, column: 0 }, { row: 1, column: 1 });
  expect(surface.pasteRich(text, html)).toBe(true);
  expect(surface.state().lastRejection).toBeNull();
}

describe('table pasted over a cell rectangle', () => {
  test('each cell takes the source cell content with its run formatting', () => {
    const surface = mount();
    pasteOverBlock(surface);
    expect(cells(surface)).toEqual([
      [['SB'], ['SI'], ['C1']],
      [['P1', 'P2'], ['SC'], ['C2']],
      [['A3'], ['B3'], ['C3']],
    ]);
    const xml = cellXml(surface);
    expect(xml[0]).toMatch(/<w:b\/>[\s\S]*<w:t>SB<\/w:t>/);
    expect(xml[1]).toMatch(/<w:i\/>[\s\S]*<w:t>SI<\/w:t>/);
    expect(xml[3]).toMatch(/<w:u w:val="single"\/>[\s\S]*<w:t>P1<\/w:t>/);
    expect(xml[4]).toMatch(/<w:strike\/>[\s\S]*<w:t>SC<\/w:t>/);
    // The pasted runs do not take the target's run size.
    expect(xml[0]).not.toContain('<w:sz w:val="20"/>');
  });

  test('the target cell keeps its cell properties and its paragraph mark', () => {
    const surface = mount();
    pasteOverBlock(surface);
    const xml = cellXml(surface);
    expect(xml[0]).toContain('<w:jc w:val="right"/>');
    expect(xml[4]).toContain('w:fill="00B0F0"');
  });

  test('a smaller table repeats over the rectangle', () => {
    const surface = mount();
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 2, column: 1 });
    expect(
      surface.pasteRich('X\tY', '<table><tr><td><b>X</b></td><td><i>Y</i></td></tr></table>')
    ).toBe(true);
    expect(cells(surface)).toEqual([
      [['X'], ['Y'], ['C1']],
      [['X'], ['Y'], ['C2']],
      [['X'], ['Y'], ['C3']],
    ]);
    const xml = cellXml(surface);
    for (const index of [0, 3, 6]) expect(xml[index]).toContain('<w:b/>');
  });

  test('a larger table is cut off at the rectangle', () => {
    const surface = mount();
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 0, column: 1 });
    expect(surface.pasteRich(SOURCE_TEXT, SOURCE_HTML)).toBe(true);
    expect(cells(surface)[0]).toEqual([['SB'], ['SI'], ['C1']]);
    expect(cells(surface).slice(1)).toEqual(ORIGINAL.slice(1));
  });

  test('the rectangle stays selected, and typing replaces the first cell', () => {
    const surface = mount();
    pasteOverBlock(surface);
    const selected = surface.state().cellSelection;
    expect(selected?.cellIds.length).toBe(4);
    surface.type('MK');
    expect(cells(surface)[0]).toEqual([['MK'], ['SI'], ['C1']]);
    expect(cells(surface)[1]).toEqual([['P1', 'P2'], ['SC'], ['C2']]);
  });

  test('one undo step restores every cell, and redo fills them again', () => {
    const surface = mount();
    pasteOverBlock(surface);
    surface.undo();
    expect(cells(surface)).toEqual(ORIGINAL);
    surface.redo();
    expect(cells(surface)[0]).toEqual([['SB'], ['SI'], ['C1']]);
  });

  test('suggesting mode strikes each cell and proposes the formatted content', () => {
    const surface = mount({ author: 'Reviewer' });
    surface.setEditingMode('suggest');
    pasteOverBlock(surface);
    const xml = cellXml(surface);
    expect(xml[0]).toContain('<w:delText>A1</w:delText>');
    expect(xml[0]).toMatch(/<w:ins [^>]*>[\s\S]*<w:b\/>[\s\S]*<w:t>SB<\/w:t>/);
    expect(xml[4]).toContain('<w:delText>B2</w:delText>');
    // Each copy is its own proposal: no two revisions share an id
    // (`w:ins` `w:id`, §17.13.5.18).
    const ids = [
      ...serializeOoxmlPart(surface.session.part()).matchAll(/<w:(ins|del) [^>]*?w:id="(\d+)"/g),
    ].map((match) => match[2]);
    expect(new Set(ids).size).toBe(ids.length);
    surface.undo();
    expect(cells(surface)).toEqual(ORIGINAL);
  });

  test('a table with merged cells keeps the plain grid rule', () => {
    const surface = mount();
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 1, column: 1 });
    surface.pasteRich(
      'ga\ngc\tgd',
      '<table><tr><td colspan="2"><b>ga</b></td></tr><tr><td>gc</td><td>gd</td></tr></table>'
    );
    expect(cells(surface)[0]![0]).toEqual(['ga']);
    expect(cellXml(surface)[0]).not.toContain('<w:b/>');
  });
});
