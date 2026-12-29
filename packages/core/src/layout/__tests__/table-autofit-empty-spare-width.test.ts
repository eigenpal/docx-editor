// With AutoFit (w:tblLayout, CT_TblLayoutType, ECMA-376 Part 1 §17.4.52; ST_TblLayoutType,
// §17.18.87), a stated w:tblW (CT_TblWidth, §17.4.63) and automatic w:tcW (CT_TblWidth, §17.4.71)
// leave spare width to share. Each column takes a part in proportion to its widest line and its
// margins (w:tblCellMar, CT_TblCellMar, §17.4.42). An empty column counts as 6 twips of content.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { TableFragmentRecord } from '../semantic-records.ts';
import { contentSizedWidths } from '../table-autofit-distribution.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
/** The widest of "T0" and "S0" at 12pt in the measured tables. */
const TEXT = 14.678;
const EMPTY = 0.3;
/** The measured edges sit on a grid of 1200 units per inch. */
const GRID = 0.06;

const run = (text: string) =>
  `<w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const paragraph = (content = '') => `<w:p>${content}</w:p>`;
const auto = '<w:tcW w:w="0" w:type="auto"/>';
const cell = (content: string, properties = auto) =>
  `<w:tc><w:tcPr>${properties}</w:tcPr>${content}</w:tc>`;
const row = (...cells: string[]) => `<w:tr>${cells.join('')}</w:tr>`;
const twoRows = (first: string, properties = auto) =>
  row(cell(first, properties), cell(paragraph(run('T0')))) +
  row(cell(first, properties), cell(paragraph(run('S0'))));

interface Options {
  readonly width?: string;
  readonly margin?: number;
  readonly mode?: number;
  readonly layout?: 'autofit' | 'fixed';
  readonly grid?: readonly number[];
}
function widthsOf(
  rows: string,
  {
    width = '<w:tblW w:w="9360" w:type="dxa"/>',
    margin = 43,
    mode = 15,
    layout = 'autofit',
    grid = [4680, 4680],
  }: Options = {}
): number[] {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr>${width}<w:tblLayout w:type="${layout}"/>` +
      `<w:tblCellMar><w:left w:w="${margin}" w:type="dxa"/><w:right w:w="${margin}" w:type="dxa"/>` +
      `</w:tblCellMar></w:tblPr><w:tblGrid>${grid.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}` +
      `</w:tblGrid>${rows}</w:tbl><w:p/><w:sectPr><w:pgSz w:w="12240" w:h="15840"/>` +
      '<w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  const table = layoutSemanticDocument(read.part, 1, {
    measurer: createFixedMeasurer(TEXT / 2, 14),
    compatibilityMode: mode,
  }).pages[0]!.fragments.find(
    (fragment): fragment is TableFragmentRecord => fragment.kind === 'table'
  )!;
  return table.rows.at(-1)!.cells.map(({ box }) => box.width);
}
/** The first column of a two-column table whose first column is empty. */
const emptyShare = (total: number, margins: number) =>
  (total * (margins + EMPTY)) / (margins + EMPTY + margins + TEXT);

describe.each([14, 15])('spare width beside an empty column in mode %i', (mode) => {
  test.each([
    [43, 91.26],
    [0, 9.36],
  ])('matches the measured edge with %i-twip margins', (margin, measured) => {
    const [first, second] = widthsOf(twoRows(paragraph()), { margin, mode });
    expect(first).toBeCloseTo(emptyShare(468, margin / 10), 6);
    expect(Math.abs(first! - measured)).toBeLessThan(GRID);
    expect(first! + second!).toBeCloseTo(468, 6);
  });

  test.each([
    ['100%', '<w:tblW w:w="5000" w:type="pct"/>', 468],
    ['7200 twips', '<w:tblW w:w="7200" w:type="dxa"/>', 360],
    ['2880 twips', '<w:tblW w:w="2880" w:type="dxa"/>', 144],
  ])('shares a width of %s', (_name, width, total) => {
    for (const margin of [0, 43, 108, 216]) {
      const [first, second] = widthsOf(twoRows(paragraph()), { width, margin, mode });
      // Before mode 15, a percentage of the text column also covers the outer cell margins.
      const outer = mode === 14 && width.includes('pct') ? margin / 10 : 0;
      expect(first! + second!).toBeCloseTo(total + outer, 6);
      expect(first).toBeCloseTo(emptyShare(total + outer, margin / 10), 6);
    }
  });

  test.each([
    ['an empty run', paragraph('<w:r/>')],
    ['a space', paragraph(run(' '))],
    ['a large paragraph mark', '<w:p><w:pPr><w:rPr><w:sz w:val="48"/></w:rPr></w:pPr></w:p>'],
  ])('counts %s as empty', (_name, content) => {
    expect(widthsOf(twoRows(content), { mode })[0]).toBeCloseTo(emptyShare(468, 4.3), 6);
  });

  test('leaves an automatic table at the width of its content', () => {
    const [first, second] = widthsOf(twoRows(paragraph()), {
      width: '<w:tblW w:w="0" w:type="auto"/>',
      mode,
    });
    expect(first).toBeCloseTo(4.3, 6);
    expect(second).toBeCloseTo(4.3 + TEXT, 6);
  });

  test('leaves a column with text in one row at the weight of its text', () => {
    const [first] = widthsOf(
      row(cell(paragraph()), cell(paragraph(run('T0')))) +
        row(cell(paragraph(run('A'))), cell(paragraph(run('S0')))),
      { mode }
    );
    const half = 4.3 + TEXT / 2;
    expect(first).toBeCloseTo((468 * half) / (half + 4.3 + TEXT), 6);
  });

  test('leaves fixed tables and absolute cell widths alone', () => {
    const grid = [2340, 7020];
    expect(widthsOf(twoRows(paragraph()), { layout: 'fixed', grid, mode })[0]).toBeCloseTo(117, 6);
    const stated = '<w:tcW w:w="2000" w:type="dxa"/>';
    expect(widthsOf(twoRows(paragraph(), stated), { mode })[0]).toBeCloseTo(100, 6);
  });
});

describe('the weight of an empty column', () => {
  const both = [true, true];
  const share = (target: number | undefined, sized = both) =>
    contentSizedWidths([10, 10], sized, [0, 20], [0, 20], target, 500, {
      insets: [0, 0],
      spareWeights: [EMPTY, 20],
    });

  test('never takes a column below a hairline or its widest line', () => {
    // The share of the empty column passes its hairline only above 67.7pt.
    expect(share(30)).toEqual([1, 29]);
    expect(share(67)).toEqual([1, 66]);
    expect(share(203)[0]).toBeCloseTo(3, 6);
    // With margins, a small spare width stays with the empty column until the text can grow.
    const tight = contentSizedWidths([10, 10], both, [4.3, 18.978], [4.3, 18.978], 23.4, 500, {
      insets: [4.3, 4.3],
      spareWeights: [4.6, 18.978],
    });
    expect(tight[1]).toBeCloseTo(18.978, 6);
    expect(tight[0]).toBeCloseTo(23.4 - 18.978, 6);
  });

  test('changes nothing without spare width, a stated width, or only automatic columns', () => {
    expect(share(21)).toEqual([1, 20]);
    expect(share(undefined)).toEqual([1, 20]);
    const plain = contentSizedWidths([10, 10], [true, false], [0, 20], [0, 20], 100, 500, {
      insets: [0, 0],
    });
    expect(share(100, [true, false])).toEqual(plain);
  });

  test('shares equally between empty columns', () => {
    const widths = contentSizedWidths([1, 1, 1], [true, true, true], [0, 0, 0], [0, 0, 0], 90, 90, {
      insets: [0, 0, 0],
      spareWeights: [EMPTY, EMPTY, EMPTY],
    });
    for (const width of widths) expect(width).toBeCloseTo(30, 6);
  });
});
