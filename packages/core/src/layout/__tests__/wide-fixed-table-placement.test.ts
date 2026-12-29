// Tables wider than the text area stay where their position puts them.
//
// A floating table centered on the margin extends past both margins by the same amount, even
// past the sheet edges. A right-aligned one keeps its right edge on the margin. A fixed table pulled left by a negative indent keeps a right-aligned number inside its narrow
// first column.
import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/index.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { ParagraphFragmentRecord, TableFragmentRecord } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const measurer = createFixedMeasurer(6, 14);

const p = (text: string, props = '') =>
  `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/>${props}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;

function layout(body: string, sectPr: string, compatibilityMode?: number) {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${body}${sectPr}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  return layoutSemanticDocument(read.part, 0, { measurer, compatibilityMode });
}

const tableOf = (pages: ReturnType<typeof layout>['pages']): TableFragmentRecord => {
  const found = pages[0]!.fragments.find((fragment) => fragment.kind === 'table');
  if (!found || found.kind !== 'table') throw new Error('no table');
  return found;
};

test('a floating table centered on the margin overhangs both margins equally', () => {
  // A4, 85.05 pt margins: a 425.2 pt text area under a 542.35 pt table.
  const sectPr =
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>' +
    '<w:pgMar w:top="993" w:right="1701" w:bottom="851" w:left="1701" w:header="708" w:footer="708"/></w:sectPr>';
  const cell = (width: number, text: string) =>
    `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${p(text)}</w:tc>`;
  const table =
    '<w:tbl><w:tblPr><w:tblpPr w:leftFromText="180" w:rightFromText="180" w:vertAnchor="page" ' +
    'w:horzAnchor="margin" w:tblpXSpec="center" w:tblpY="861"/><w:tblW w:w="10847" w:type="dxa"/>' +
    '<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="5495"/><w:gridCol w:w="5352"/></w:tblGrid>' +
    `<w:tr>${cell(5495, 'Left column')}${cell(5352, 'Right column')}</w:tr></w:tbl>`;
  const result = layout(table + p(''), sectPr);
  const page = result.pages[0]!;
  const fragment = tableOf(result.pages);
  // Fragment boxes are relative to the content box.
  const left = page.contentBox.x + fragment.box.x - page.box.x;
  const right = page.box.width - (left + fragment.box.width);
  expect(fragment.box.width).toBeCloseTo(542.35, 1);
  expect(left).toBeCloseTo(right, 1);
  expect(left).toBeGreaterThan(0);
});

// `w:tblpPr` (CT_TblPPr, ECMA-376 Part 1 §17.4.57) aligns the entire frame to its `w:horzAnchor`
// (ST_HAnchor, §17.18.35) with `w:tblpXSpec` (ST_XAlign, §22.9.2.18).
describe.each([14, 15])('a floating table wider than the sheet in mode %i', (mode) => {
  const LETTER =
    '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
    '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>';
  interface Shape {
    readonly second?: number;
    readonly autofit?: boolean;
    readonly indent?: number;
  }
  /** A 120pt column and a second one, 544pt wide by default, on a 612pt sheet. */
  const lay = (position: string, { second = 10880, autofit, indent }: Shape = {}) => {
    const cell = (width: number, text: string) =>
      `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${p(text)}</w:tc>`;
    const table =
      `<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="page" ${position} w:tblpY="2200"/>` +
      `<w:tblW w:w="${2400 + second}" w:type="dxa"/><w:jc w:val="center"/>` +
      (indent === undefined ? '' : `<w:tblInd w:w="${indent}" w:type="dxa"/>`) +
      `<w:tblLayout w:type="${autofit ? 'autofit' : 'fixed'}"/><w:tblCellMar>` +
      '<w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
      `<w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="${second}"/></w:tblGrid>` +
      `<w:tr>${cell(2400, 'First')}${cell(second, 'Second')}</w:tr></w:tbl>`;
    const page = layout(table + p('After'), LETTER, mode).pages[0]!;
    const fragment = tableOf([page]);
    const sheet = (x: number) => page.contentBox.x - page.box.x + x;
    return {
      left: sheet(fragment.box.x),
      width: fragment.box.width,
      secondCell: sheet(fragment.rows[0]!.cells[1]!.box.x),
      top: page.contentBox.y - page.box.y + fragment.box.y,
    };
  };
  const margin = (spec: string) => `w:horzAnchor="margin" w:tblpXSpec="${spec}"`;

  test('a centered table passes both sheet edges by the same amount', () => {
    const placed = lay(margin('center'));
    expect(placed.width).toBeCloseTo(664, 3);
    expect(placed.left).toBeCloseTo(-26, 3);
    expect(placed.secondCell).toBeCloseTo(94, 3);
  });

  test('a right-aligned table keeps its right edge on the margin', () => {
    for (const spec of ['right', 'outside'])
      expect(lay(margin(spec)).left).toBeCloseTo(540 - 664, 3);
  });

  test('an AutoFit table with the same columns takes the same place', () => {
    for (const spec of ['center', 'right']) {
      const placed = lay(margin(spec), { autofit: true });
      expect(placed.width).toBeCloseTo(664, 3);
      expect(placed.left).toBeCloseTo(spec === 'center' ? -26 : -124, 3);
    }
  });

  test('controls: a table that stays on the sheet and the vertical position', () => {
    const narrow = lay(margin('center'), { second: 8400 });
    expect(narrow.left).toBeCloseTo(36, 3);
    expect(lay(margin('center')).top).toBeCloseTo(narrow.top, 6);
    expect(lay(margin('right')).top).toBeCloseTo(narrow.top, 6);
  });

  test('controls: an offset stops at the sheet edge', () => {
    // Before mode 15 the first cell content takes the position, 5.4pt inside the grid.
    const inset = mode === 14 ? 5.4 : 0;
    expect(lay('w:horzAnchor="margin" w:tblpX="-4000"').left).toBeCloseTo(-inset, 3);
    expect(lay('w:horzAnchor="page" w:tblpX="-4000"').left).toBeCloseTo(-inset, 3);
  });

  test('controls: a negative indent moves a centered table no further out', () => {
    expect(lay(margin('center'), { indent: -400 }).left).toBeCloseTo(-26, 3);
  });
});

test('a right-aligned number stays inside a narrow first column of a fixed table', () => {
  const sectPr =
    '<w:sectPr><w:pgSz w:w="11907" w:h="16840"/>' +
    '<w:pgMar w:top="1985" w:right="1134" w:bottom="1418" w:left="1134" w:header="720" w:footer="720"/></w:sectPr>';
  const cell = (width: number, inner: string) =>
    `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${inner}</w:tc>`;
  const table =
    '<w:tbl><w:tblPr><w:tblW w:w="10065" w:type="dxa"/><w:tblInd w:w="-356" w:type="dxa"/>' +
    '<w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="70" w:type="dxa"/><w:right w:w="70" w:type="dxa"/></w:tblCellMar>' +
    '</w:tblPr><w:tblGrid><w:gridCol w:w="568"/><w:gridCol w:w="5245"/><w:gridCol w:w="4252"/></w:tblGrid>' +
    `<w:tr>${cell(568, p('1', '<w:jc w:val="right"/>'))}${cell(5245, p('Item'))}${cell(4252, p('Value'))}</w:tr></w:tbl>`;
  const fragment = tableOf(layout(table + p(''), sectPr).pages);
  const first = fragment.rows[0]!.cells[0]!;
  const paragraph = first.blocks[0] as ParagraphFragmentRecord;
  const columnWidth = fragment.columnEdges[1]! - fragment.columnEdges[0]!;
  expect(columnWidth).toBeCloseTo(28.4, 1);
  for (const line of paragraph.lines) {
    // Cell and line boxes share the content-box frame.
    expect(line.box.x).toBeGreaterThanOrEqual(first.box.x);
    expect(line.box.x + line.box.width).toBeLessThanOrEqual(first.box.x + first.box.width + 0.01);
  }
});
