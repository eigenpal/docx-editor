// A cell that spans columns covers the spacing between them. In a fixed w:tblLayout
// (CT_TblLayoutType, ECMA-376 Part 1 §17.4.52) with an automatic w:tblW (CT_TblWidth, §17.4.63),
// its absolute w:tcW (CT_TblWidth, §17.4.71) includes the w:tblCellSpacing (CT_TblWidth, §17.4.43
// and §17.4.45) inside its w:gridSpan (CT_DecimalNumber, §17.4.17).
// Expected positions of these tables in modes 14 and 15.
import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlElement } from '../../store/package/ooxml-tree.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { readTableStructure } from '../semantic-table.ts';
import {
  AUTO_PREFERRED_WIDTH,
  gridColumnElements,
  resolveColumnWidthsPt,
  type CellWidthClaim,
} from '../table-widths.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const GRID = [1412, 1412, 1412, 1412, 1412, 1415];
const UNEVEN = [900, 1700, 1200, 1600, 1400, 1675];
const SPANS = [
  [1, 1, 2, 2],
  [1, 3, 2],
  [1, 2, 1, 2],
];
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

interface Shape {
  readonly grid?: readonly number[];
  readonly spans?: readonly (readonly number[])[];
  /** `w:tblCellSpacing` in twips, or `null` for none. */
  readonly spacing: number | null;
  /** Where the spacing is stated. Both by default. */
  readonly on?: 'table' | 'rows';
  readonly width?: string;
  readonly layout?: string;
  readonly rules?: boolean;
  /** Replaces the `w:tcW` attributes of a cell. */
  readonly tcW?: (twips: number, span: number) => string;
  readonly firstRow?: string;
}

/** The preferred width of a cell: its grid columns, less the spacing around the cell. */
const preferred = (grid: readonly number[], start: number, span: number, spacing: number) =>
  sum(grid.slice(start, start + span)) -
  spacing * (2 + (start === 0 ? 1 : 0) + (start + span === grid.length ? 1 : 0));

function rowOf(shape: Shape, spans: readonly number[], skip = 0, skipWidth = '') {
  const { grid = GRID, spacing } = shape;
  let start = skip;
  const cells = spans.map((span) => {
    const twips = preferred(grid, start, span, spacing ?? 0);
    const column = start;
    start += span;
    return (
      `<w:tc><w:tcPr><w:tcW ${shape.tcW?.(twips, span) ?? `w:w="${twips}" w:type="dxa"`}/>` +
      (span > 1 ? `<w:gridSpan w:val="${span}"/>` : '') +
      `</w:tcPr><w:p><w:r><w:t>C${column}</w:t></w:r></w:p></w:tc>`
    );
  });
  const after = grid.length - start;
  const gap =
    spacing === null || shape.on === 'table'
      ? ''
      : `<w:tblCellSpacing w:w="${spacing}" w:type="dxa"/>`;
  return (
    `<w:tr><w:trPr>${skip ? `<w:gridBefore w:val="${skip}"/>` : ''}` +
    `${after > 0 ? `<w:gridAfter w:val="${after}"/>` : ''}${skipWidth}${gap}</w:trPr>` +
    `${cells.join('')}</w:tr>`
  );
}

function bodyPart(shape: Shape) {
  const { grid = GRID, spans = SPANS, spacing } = shape;
  const size = shape.rules === false ? 0 : 4;
  const rules = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map((side) => `<w:${side} w:val="${size ? 'single' : 'nil'}" w:sz="${size}" w:space="0"/>`)
    .join('');
  const parsed = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:tbl><w:tblPr>` +
      '<w:tblpPr w:vertAnchor="text" w:horzAnchor="page" w:tblpX="1948" w:tblpY="1"/>' +
      (shape.width ?? '<w:tblW w:w="0" w:type="auto"/>') +
      (spacing === null || shape.on === 'rows'
        ? ''
        : `<w:tblCellSpacing w:w="${spacing}" w:type="dxa"/>`) +
      `<w:tblBorders>${rules}</w:tblBorders>` +
      (shape.layout ?? '<w:tblLayout w:type="fixed"/>') +
      '<w:tblCellMar><w:left w:w="90" w:type="dxa"/><w:right w:w="90" w:type="dxa"/></w:tblCellMar>' +
      `</w:tblPr><w:tblGrid>${grid.map((width) => `<w:gridCol w:w="${width}"/>`).join('')}</w:tblGrid>` +
      `${shape.firstRow ?? ''}${spans.map((row) => rowOf(shape, row)).join('')}</w:tbl><w:p/>` +
      '</w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.part;
}

/** The table width and the cells of each row, in twips from the first text of the table. */
function place(shape: Shape, mode = 15) {
  const layout = layoutSemanticDocument(bodyPart(shape), 1, {
    measurer: createFixedMeasurer(6, 14),
    compatibilityMode: mode,
    geometry: {
      width: 595.3,
      height: 842,
      margin: { top: 72, right: 72, bottom: 72, left: 72 },
    },
  });
  const table = layout.pages[0]!.fragments.find((fragment) => fragment.kind === 'table');
  if (table?.kind !== 'table') throw new Error('Missing table');
  const texts = table.rows.map((row) =>
    row.cells.map(({ blocks }) => {
      const block = blocks[0]!;
      if (block.kind !== 'paragraph') throw new Error('Missing paragraph');
      return block.lines[0]!.spans[0]!.box.x;
    })
  );
  return {
    width: table.box.width * 20,
    cells: table.rows.map((row) => row.cells.map(({ box }) => box.width * 20)),
    texts: texts.map((row) => row.map((x) => (x - texts[0]![0]!) * 20)),
  };
}

/** The preferred widths and the text positions that one shared set of column edges gives. */
function expected({ grid = GRID, spans = SPANS, spacing }: Shape) {
  const cells: number[][] = [];
  const texts: number[][] = [];
  for (const row of spans) {
    let start = 0;
    const widths: number[] = [];
    const lefts: number[] = [];
    for (const span of row) {
      widths.push(preferred(grid, start, span, spacing ?? 0));
      // The first column holds the spacing of the table edge as well.
      lefts.push(sum(grid.slice(0, start)) - (start === 0 ? 0 : (spacing ?? 0)));
      start += span;
    }
    cells.push(widths);
    texts.push(lefts);
  }
  return { cells, texts };
}

const rounded = (rows: readonly (readonly number[])[]) =>
  rows.map((row) => row.map((value) => Math.round(value * 100) / 100));

function expectShared(shape: Shape, mode: number) {
  const placed = place(shape, mode);
  const { cells, texts } = expected(shape);
  expect(rounded(placed.cells)).toEqual(cells);
  expect(rounded(placed.texts)).toEqual(texts);
  expect(placed.width).toBeCloseTo(sum(shape.grid ?? GRID), 4);
}

describe('spanning cells count the spacing between their columns once', () => {
  for (const mode of [14, 15]) {
    test(`every spacing keeps one set of column edges in mode ${mode}`, () => {
      for (const spacing of [null, 0, 7, 40, 120])
        for (const grid of [GRID, UNEVEN])
          for (const rules of [true, false]) expectShared({ spacing, grid, rules }, mode);
    });

    test(`the fourth cell and the table keep their place in mode ${mode}`, () => {
      const placed = place({ spacing: 120 }, mode);
      // Two spanning cells and one spanning cell reach the same edge.
      for (const row of placed.texts) expect(row.at(-1)!).toBeCloseTo(5528, 4);
      expect(placed.width / 20).toBeCloseTo(423.75, 5);
    });

    test(`spacing on the table only or on every row only in mode ${mode}`, () => {
      for (const on of ['table', 'rows'] as const) expectShared({ spacing: 40, on }, mode);
    });

    test(`a leading span, repeated rows and another row order in mode ${mode}`, () => {
      const rows = [[3, 1, 2], ...SPANS, ...SPANS, [6]];
      for (const spans of [rows, [...rows].reverse(), [[3, 1, 2]], [[6], [2, 4]]])
        for (const grid of [GRID, UNEVEN]) expectShared({ spacing: 40, spans, grid }, mode);
    });

    test(`cells without a span keep their widths in mode ${mode}`, () => {
      expectShared({ spacing: 40, spans: [[1, 1, 1, 1, 1, 1]] }, mode);
    });
  }

  test('a wider spanning cell keeps its width in any row order', () => {
    // Two spacings more than the other rows ask for over the same columns.
    const spans = [
      [2, 4],
      [2, 4],
    ];
    const widths = [2744, 2664];
    for (const order of [widths, [...widths].reverse()]) {
      let next = 0;
      const placed = place({
        spacing: 40,
        spans,
        tcW: (twips, span) =>
          `w:w="${span === 2 ? order[next++ % order.length] : twips}" w:type="dxa"`,
      });
      for (const [first, rest] of placed.cells) {
        expect(first).toBeCloseTo(2744, 4);
        expect(rest).toBeCloseTo(preferred(GRID, 2, 4, 40), 4);
      }
    }
  });

  test('spacing wider than the columns leaves no empty column', () => {
    const body = bodyPart({ spacing: 1400, tcW: () => 'w:w="20" w:type="dxa"' }).root
      .children[0] as OoxmlElement;
    const table = body.children[0] as OoxmlElement;
    const widths = readTableStructure(
      table,
      432,
      0,
      undefined,
      'all-markup',
      undefined,
      15
    )!.columnWidthsPt;
    for (const width of widths) expect(width).toBeGreaterThan(0);
  });
});

describe('other width statements keep their rules', () => {
  test('a skipped column keeps the edges of the other rows', () => {
    const shape: Shape = { spacing: 40 };
    const before = '<w:wBefore w:w="1292" w:type="dxa"/>';
    const after = '<w:wAfter w:w="2707" w:type="dxa"/>';
    for (const firstRow of [
      rowOf(shape, [1, 2, 2], 1, before),
      rowOf(shape, [3, 2], 1),
      rowOf(shape, [1, 3], 0, after),
      rowOf(shape, [2, 2], 0),
    ]) {
      const placed = place({ ...shape, firstRow });
      expect(rounded(placed.cells.slice(1))).toEqual(expected(shape).cells);
      expect(placed.width).toBeCloseTo(8475, 4);
    }
  });

  test('a stated table width, AutoFit, hidden rows, and widths that are not absolute', () => {
    const body = bodyPart({ spacing: 40 }).root.children[0] as OoxmlElement;
    const gridCols = gridColumnElements(body.children[0] as OoxmlElement);
    const claims = SPANS.flatMap((row) => {
      let start = 0;
      return row.map((span): CellWidthClaim => {
        const value = preferred(GRID, start, span, 40) / 20;
        start += span;
        return { start: start - span, span, preferred: { type: 'dxa', value } };
      });
    });
    const input = {
      gridCols,
      claims,
      columnCount: GRID.length,
      contentWidthPt: 451.3,
      tableWidth: AUTO_PREFERRED_WIDTH,
      layoutFixed: true,
    };
    type Input = Parameters<typeof resolveColumnWidthsPt>[0];
    /** Whether the gaps inside the spanning cells change the columns. */
    const counts = (change: Partial<Input>) => {
      const [apart, ignored] = [4, 0].map((cellGapPt) =>
        resolveColumnWidthsPt({ ...input, spacing: { gapsPt: 28, cellGapPt }, ...change })
      );
      return !Bun.deepEquals(apart, ignored);
    };
    expect(counts({})).toBe(true);
    expect(counts({ tableWidth: { type: 'dxa', value: 400 } })).toBe(false);
    expect(counts({ tableWidth: { type: 'pct', value: 90 } })).toBe(false);
    expect(counts({ layoutFixed: false })).toBe(false);
    expect(counts({ hasOmittedRows: true })).toBe(false);
    for (const width of [AUTO_PREFERRED_WIDTH, { type: 'pct', value: 20 }] as const)
      expect(counts({ claims: claims.map((claim) => ({ ...claim, preferred: width })) })).toBe(
        false
      );
    expect(counts({ claims: claims.map((claim) => ({ ...claim, skipped: true })) })).toBe(false);
    expect(counts({ claims: claims.filter((claim) => claim.span === 1) })).toBe(false);
  });
});
