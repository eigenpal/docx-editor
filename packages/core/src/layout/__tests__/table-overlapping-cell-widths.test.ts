// Rows can split the same columns differently, so that a column has no cell of its own. The
// cells that end at each edge then settle it: w:tcW (CT_TblWidth, ECMA-376 Part 1 §17.4.71)
// over w:gridSpan (CT_DecimalNumber, §17.4.17), as ST_TblLayoutType (§17.18.87) describes.
// Expected widths of these tables in modes 14 and 15.
import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlElement } from '../../store/package/ooxml-tree.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { readTableStructure } from '../semantic-table.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const AUTO = '<w:tblW w:w="0" w:type="auto"/>';
const FIXED = `${AUTO}<w:tblLayout w:type="fixed"/>`;
const GRID = [1700, 2000, 1900];

/** One cell as `[columns, twips]`, or as `twips` for a single column. */
type Cell = number | readonly [number, number];
const cell = (entry: Cell, type = 'dxa', content = '<w:r><w:t>c</w:t></w:r>') => {
  const [span, width] = typeof entry === 'number' ? [1, entry] : entry;
  return (
    `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="${type}"/>` +
    (span > 1 ? `<w:gridSpan w:val="${span}"/>` : '') +
    `</w:tcPr><w:p>${content}</w:p></w:tc>`
  );
};
const row = (...cells: Cell[]) => `<w:tr>${cells.map((entry) => cell(entry)).join('')}</w:tr>`;

function bodyPart(grid: readonly number[], tblPr: string, rows: string) {
  const columns = grid.map((width) => `<w:gridCol w:w="${width}"/>`).join('');
  const parsed = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr>${tblPr}</w:tblPr>` +
      `<w:tblGrid>${columns}</w:tblGrid>${rows}</w:tbl><w:p/><w:sectPr>` +
      '<w:pgSz w:w="12240" w:h="15840"/>' +
      '<w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr>' +
      '</w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.part;
}

/** The painted column edges of the table, in twips, in a 8640-twip text column. */
function edges(grid: readonly number[], tblPr: string, rows: string, mode = 15): number[] {
  const layout = layoutSemanticDocument(bodyPart(grid, tblPr, rows), 1, {
    measurer: createFixedMeasurer(6, 14),
    compatibilityMode: mode,
  });
  const table = layout.pages[0]!.fragments[0]!;
  if (table.kind !== 'table') throw new Error('Missing table');
  const seen = new Set([0]);
  for (const placed of table.rows)
    for (const { box } of placed.cells)
      seen.add(Math.round((box.x + box.width - table.box.x) * 20));
  return [...seen].sort((a, b) => a - b);
}

/** The columns that the table structure resolves, in twips. */
function columns(
  grid: readonly number[],
  tblPr: string,
  rows: string,
  { view = 'all-markup' as 'all-markup' | 'proposed', depth = 0, room = 432 } = {}
): number[] {
  const body = bodyPart(grid, tblPr, rows).root.children[0] as OoxmlElement;
  const table = body.children[0] as OoxmlElement;
  return readTableStructure(table, room, depth, undefined, view, undefined, 15)!.columnWidthsPt.map(
    (width) => Math.round(width * 20)
  );
}

const LEFT = row([2, 3100], 1900);
const RIGHT = row(1700, [2, 4500]);

describe('cells that end at every column edge settle the columns', () => {
  const cases: readonly (readonly [string, readonly number[], readonly string[], number[]])[] = [
    ['a wide cell fills its last column', GRID, [LEFT, RIGHT], [0, 1700, 3100, 6200]],
    [
      'agreeing rows narrow the middle column',
      GRID,
      [LEFT, row(1700, [2, 3300])],
      [0, 1700, 3100, 5000],
    ],
    [
      'agreeing rows widen the middle column',
      GRID,
      [row([2, 4300], 1900), row(1700, [2, 3300])],
      [0, 1700, 4300, 6200],
    ],
    [
      'a full-width cell moves only the last edge',
      GRID,
      [LEFT, RIGHT, row([3, 6800])],
      [0, 1700, 3100, 6800],
    ],
    [
      'two columns have no cell of their own',
      [1700, 2000, 1200, 1900],
      [row([2, 3100], [2, 3100]), row(1700, [3, 5700]), row([3, 5500], 1900)],
      [0, 1700, 3100, 5500, 7400],
    ],
  ];
  for (const [name, grid, rows, expected] of cases) {
    test(name, () => {
      const seeds = [grid, grid.map(() => 3000), grid.map((_, index) => 600 + 900 * index)];
      for (const tblPr of [AUTO, FIXED])
        for (const mode of [14, 15])
          for (const seed of seeds)
            for (const order of [rows, [...rows].reverse()])
              expect(edges(seed, tblPr, order.join(''), mode)).toEqual(expected);
    });
  }

  test('a right-to-left table mirrors the columns', () => {
    expect(columns(GRID, `<w:bidiVisual/>${AUTO}`, LEFT + RIGHT)).toEqual([3100, 1400, 1700]);
  });

  test('a nested table settles the same columns and still fits its cell', () => {
    expect(columns(GRID, AUTO, LEFT + RIGHT, { depth: 1 })).toEqual([1700, 1400, 3100]);
    expect(columns(GRID, AUTO, LEFT + RIGHT, { depth: 1, room: 155 })).toEqual([850, 700, 1550]);
  });

  test('columns wider than the page still shrink to it, and a long word still widens one', () => {
    const wide = row([2, 6200], 3800) + row(3400, [2, 9000]);
    expect(edges(GRID, AUTO, wide).at(-1)).toBe(8640);
    expect(edges(GRID, FIXED, wide)).toEqual([0, 3400, 6200, 12400]);
    const word = `<w:tr>${cell(1700, 'dxa', `<w:r><w:t>${'w'.repeat(20)}</w:t></w:r>`)}${cell([2, 4500])}</w:tr>`;
    expect(edges(GRID, AUTO, LEFT + word)[1]!).toBeGreaterThan(2100);
  });

  test('tracked text gives every view the same columns', () => {
    const revised =
      '<w:del w:id="1" w:author="A"><w:r><w:delText>old</w:delText></w:r></w:del>' +
      '<w:ins w:id="2" w:author="B"><w:r><w:t>new</w:t></w:r></w:ins>';
    const rows = `<w:tr>${cell([2, 3100], 'dxa', revised)}${cell(1900)}</w:tr>${RIGHT}`;
    for (const view of ['all-markup', 'proposed'] as const)
      expect(columns(GRID, AUTO, rows, { view })).toEqual([1700, 1400, 3100]);
  });
});

describe('the grid keeps a column that the cells do not settle', () => {
  test('an edge where no absolute cell ends', () => {
    expect(columns(GRID, AUTO, RIGHT)).toEqual(GRID);
    const automatic = `<w:tr>${cell([2, 0], 'auto')}${cell(1900)}</w:tr>`;
    expect(columns(GRID, AUTO, automatic + RIGHT)).toEqual(GRID);
  });

  test('a span that ends before or within one point of the previous edge', () => {
    for (const width of [1500, 1700, 1719])
      expect(columns(GRID, AUTO, row([2, width], 1900) + RIGHT)).toEqual(GRID);
    expect(columns(GRID, AUTO, row([2, 1720], 1900) + RIGHT)).toEqual([1700, 20, 4480]);
  });

  test('a percentage cell, a skipped column, and a hidden row', () => {
    const percent = `<w:tr>${cell([3, 5000], 'pct')}</w:tr>`;
    expect(columns(GRID, FIXED, LEFT + RIGHT + percent)).toEqual(GRID);
    const skipped =
      '<w:tr><w:trPr><w:gridBefore w:val="1"/><w:wBefore w:w="1700" w:type="dxa"/></w:trPr>' +
      `${cell([2, 4500])}</w:tr>`;
    expect(columns(GRID, AUTO, LEFT + skipped)).toEqual(GRID);
    const deleted = LEFT.replace('<w:tr>', '<w:tr><w:trPr><w:del w:id="3" w:author="A"/></w:trPr>');
    expect(columns(GRID, AUTO, LEFT + RIGHT + deleted, { view: 'proposed' })).toEqual(GRID);
  });

  test('a stated table width and cell spacing', () => {
    const stated = columns(GRID, '<w:tblW w:w="5600" w:type="dxa"/>', LEFT + RIGHT);
    expect(stated).toEqual(GRID);
    const spaced = columns(GRID, `${AUTO}<w:tblCellSpacing w:w="40" w:type="dxa"/>`, LEFT + RIGHT);
    expect(spaced[1]!).toBeGreaterThan(spaced[0]!);
  });
});
