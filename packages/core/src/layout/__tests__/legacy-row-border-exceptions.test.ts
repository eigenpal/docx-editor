import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';

// ECMA-376 Part 1 §17.4.60 w:tblPrEx (CT_TblPrEx) lets one row replace the table's
// w:tblBorders (CT_TblBorders, §17.4.39). Before mode 15, an AutoFit table (w:tblLayout,
// CT_TblLayoutType, §17.4.52, ST_TblLayoutType §17.18.87) with an automatic w:tblW
// (CT_TblWidth, §17.4.63) aligns its cell text to the text edge plus w:tblInd (CT_TblWidth,
// §17.4.50). A side rule whose inner half fits the cell margin leaves that grid in place.

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const TEXT_PT = 468;
const MARGIN_PT = 5.4;
const WIDTHS = [84, 96, 112, 148];

const rule = (side: string, val = 'single', sz = 4) =>
  `<w:${side} w:val="${val}" w:sz="${sz}" w:space="0" w:color="auto"/>`;
const borders = (...sides: string[]) => `<w:tblBorders>${sides.join('')}</w:tblBorders>`;
const BOTH = borders(rule('left'), rule('right'));
const cell = (text: string, twips: number, tcPr = '') =>
  `<w:tc><w:tcPr><w:tcW w:w="${twips}" w:type="dxa"/>${tcPr}</w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
const span = (count: number) => `<w:gridSpan w:val="${count}"/>`;

interface Shape {
  readonly mode?: number;
  /** The row exceptions of the first row and of the second row. */
  readonly rows?: readonly [string, string];
  readonly indent?: number;
  readonly widths?: readonly number[];
  readonly margins?: readonly [number, number];
  readonly layoutType?: string;
  readonly jc?: string;
  /** Extra properties of the second row's first cell. */
  readonly tcPr?: string;
}

function layout({
  mode = 14,
  rows = ['', ''],
  indent = 108,
  widths = WIDTHS,
  margins = [108, 108],
  layoutType = 'autofit',
  jc = 'left',
  tcPr = '',
}: Shape = {}) {
  const twips = widths.map((width) => width * 20);
  const exception = (content: string) => (content ? `<w:tblPrEx>${content}</w:tblPrEx>` : '');
  // The first row holds two merged cells, so no cell spans the whole grid.
  const xml =
    `<w:document xmlns:w="${W}" xmlns:foreign="urn:not-word"><w:body><w:tbl><w:tblPr>` +
    `<w:tblW w:w="0" w:type="auto"/><w:jc w:val="${jc}"/>` +
    `<w:tblInd w:w="${indent}" w:type="dxa"/><w:tblLayout w:type="${layoutType}"/>` +
    `<w:tblCellMar><w:left w:w="${margins[0]}" w:type="dxa"/>` +
    `<w:right w:w="${margins[1]}" w:type="dxa"/></w:tblCellMar></w:tblPr>` +
    `<w:tblGrid>${twips.map((width) => `<w:gridCol w:w="${width}"/>`).join('')}</w:tblGrid>` +
    `<w:tr>${exception(rows[0])}${cell('A', twips[0]! + twips[1]!, span(2))}` +
    `${cell('B', twips[2]! + twips[3]!, span(2))}</w:tr>` +
    `<w:tr>${exception(rows[1])}` +
    twips.map((width, index) => cell(`c${index}`, width, index === 0 ? tcPr : '')).join('') +
    '</w:tr></w:tbl><w:p/></w:body></w:document>';
  const part = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'app/xml' });
  if (!part.ok) throw new Error(part.reason);
  const result = layoutSemanticDocument(part.part, 0, {
    compatibilityMode: mode,
    measurer: createFixedMeasurer(5, 12),
    geometry: {
      width: TEXT_PT + 144,
      height: 792,
      margin: { left: 72, right: 72, top: 72, bottom: 72 },
    },
  });
  const table = result.pages[0]!.fragments[0]!;
  if (table.kind !== 'table') throw new Error('Missing table');
  return {
    edges: table.columnEdges,
    width: table.box.width,
    // Text positions from the leading text edge, row by row.
    text: table.rows.map((row) =>
      row.cells.map(({ blocks }) => {
        const block = blocks[0]!;
        if (block.kind !== 'paragraph') throw new Error('Missing paragraph');
        return block.lines[0]!.spans[0]!.box.x;
      })
    ),
  };
}

const each = (content: string) => [content, content] as const;
const sides = (val: string, sz: number) => borders(rule('left', val, sz), rule('right', val, sz));
const ACCEPTED: Record<string, readonly [string, string]> = {
  'both sides in every row': each(BOTH),
  'both sides in the first row': [BOTH, ''],
  'both sides in the second row': ['', BOTH],
  'the left side alone': each(borders(rule('left'))),
  'the right side alone': each(borders(rule('right'))),
  'the start side alone': each(borders(rule('start'))),
  'the end side alone': each(borders(rule('end'))),
  'all four edges': each(borders(...['top', 'left', 'bottom', 'right'].map((side) => rule(side)))),
  '1pt thick rules': each(sides('thick', 8)),
  '10pt single rules': each(sides('single', 80)),
};

describe('outer border exceptions of rows in an older AutoFit table', () => {
  for (const mode of [11, 14]) {
    for (const [name, rows] of Object.entries(ACCEPTED)) {
      test(`mode ${mode}: ${name} keep the text of every row on the grid`, () => {
        const table = layout({ mode, rows });
        const plain = layout({ mode });
        // The indent moves the text, not the cell edge, off the text edge.
        for (const row of table.text) expect(row[0]).toBeCloseTo(5.4, 6);
        expect(table.text).toEqual(plain.text);
        expect(table.edges).toEqual(plain.edges);
      });
    }

    test(`mode ${mode}: a grid wider than its room keeps the outer cell margins`, () => {
      const widths = [120, 135, 105, 180];
      const table = layout({ mode, rows: each(BOTH), widths });
      expect(table.width).toBeCloseTo(TEXT_PT + 2 * MARGIN_PT - 5.4, 6);
      expect(table.text).toEqual(layout({ mode, widths }).text);
    });
  }

  for (const indent of [0, -80])
    test(`an indent of ${indent} twips places the text`, () => {
      const table = layout({ indent, rows: each(BOTH) });
      for (const row of table.text) expect(row[0]).toBeCloseTo(indent / 20, 6);
    });

  test('a cell that clears the exception stays on the grid', () => {
    const tcPr = '<w:tcBorders><w:left w:val="nil"/></w:tcBorders>';
    expect(layout({ rows: each(BOTH), tcPr }).text).toEqual(layout().text);
  });

  test('each rule needs only the cell margin on its own side', () => {
    const margins = [108, 0] as const;
    const plain = layout({ margins });
    const left = layout({ margins, rows: each(borders(rule('left'))) });
    expect(left.text).toEqual(plain.text);
    const right = layout({ margins, rows: each(borders(rule('right'))) });
    expect(right.text[0]![0]).toBeCloseTo(plain.text[0]![0]! + MARGIN_PT, 6);
  });
});

describe('row exceptions that keep the ordinary geometry', () => {
  const refused: Record<string, string> = {
    'a rule whose inner half passes the margin': borders(rule('left', 'single', 96)),
    'double rules': sides('double', 12),
    'an inside rule': borders(rule('left'), rule('insideV')),
    'a foreign side': borders('<foreign:left w:val="single" w:sz="4"/>'),
    'a side without a style': borders('<w:left/>'),
    'a side margin': `${BOTH}<w:tblCellMar><w:left w:w="40" w:type="dxa"/></w:tblCellMar>`,
    'another indent': `<w:tblInd w:w="240" w:type="dxa"/>${BOTH}`,
    'another width': `<w:tblW w:w="4000" w:type="dxa"/>${BOTH}`,
  };
  for (const [name, content] of Object.entries(refused))
    test(name, () => {
      // Without the older reference box, the cell edge meets the indented text edge.
      const table = layout({ rows: ['', content] });
      expect(table.text[0]![0]).toBeCloseTo(5.4 + MARGIN_PT, 6);
    });

  test('a right-aligned table', () => {
    const table = layout({ jc: 'right', rows: each(BOTH) });
    const plain = layout({ jc: 'right' });
    expect(table.text[0]![0]).toBeCloseTo(plain.text[0]![0]! - MARGIN_PT, 6);
  });
});

describe('border exceptions leave other layouts alone', () => {
  test('a fixed table before mode 15 matches the table without exceptions', () => {
    const fixed = { layoutType: 'fixed' };
    expect(layout({ ...fixed, rows: each(BOTH) }).text).toEqual(layout(fixed).text);
  });

  test('mode 15 aligns the outer edge of the rule', () => {
    const table = layout({ mode: 15, rows: each(BOTH) });
    for (const row of table.text) expect(row[0]).toBeCloseTo(5.4 + 0.25 + MARGIN_PT, 6);
  });
});
