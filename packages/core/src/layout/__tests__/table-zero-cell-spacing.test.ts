// An authored `<w:tblCellSpacing w:w="0" w:type="dxa"/>` (CT_TblWidth, ECMA-376 Part 1 §17.4.87)
// on the table (§17.4.45) or on every row (§17.4.43). The conflict rules of `w:tcBorders`
// (§17.4.66) and `w:tblBorders` (§17.4.38) would collapse its borders. Layout keeps them apart
// with no gap, and collapses them for an omitted or `nil` spacing.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlElement, type OoxmlPart } from '@docx-editor.dev/core/store';
import { applyTreeOp } from '../../store/store/tree-ops.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { createLayoutSession } from '../layout-session.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { readTableStructure } from '../semantic-table.ts';
import { tableBordersCollapse } from '../table-cell-spacing.ts';
import { spacedTableFrameBorders } from '../table-spacing-frame.ts';
import type { TableFragmentRecord } from '../semantic-records.ts';
import { read, W } from './table-row-keep-fixtures.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';

const spacing = (w: string, type?: string) =>
  `<w:tblCellSpacing w:w="${w}"${type === undefined ? '' : ` w:type="${type}"`}/>`;
const ZERO = spacing('0', 'dxa');
const TEN = spacing('10', 'dxa');
const NIL = spacing('0', 'nil');

const SIDES = ['top', 'left', 'bottom', 'right'];
const edges = (sides: readonly string[], eighths: number) =>
  sides.map((side) => `<w:${side} w:val="single" w:sz="${eighths}" w:color="000000"/>`).join('');
const cellBorders = (eighths: number) => `<w:tcBorders>${edges(SIDES, eighths)}</w:tcBorders>`;
const tableBorders = (eighths: number) =>
  `<w:tblBorders>${edges([...SIDES, 'insideH', 'insideV'], eighths)}</w:tblBorders>`;

interface Options {
  /** `w:tblCellSpacing` of the table. */
  readonly table?: string;
  /** `w:tblCellSpacing` of each row, or of every row. */
  readonly rows?: string | readonly string[];
  readonly count?: number;
  readonly cellBorder?: number;
  readonly tableBorder?: number;
  readonly autofit?: boolean;
  readonly style?: string;
  readonly bidi?: boolean;
  /** Row properties besides the spacing, such as `w:trHeight`. */
  readonly rowProperties?: (row: number) => string;
  /** `w:tcPr` content after the width and before the borders. */
  readonly cellProperties?: (row: number, column: number) => string;
  /** Block content of a cell, in place of its one short paragraph. */
  readonly content?: (row: number, column: number) => string | undefined;
}

const WIDTHS = [1200, 2400, 1600];

function body(options: Options): string {
  const rows = Array.from({ length: options.count ?? 4 }, (_, index) => {
    const own = typeof options.rows === 'object' ? options.rows[index] : options.rows;
    const cells = WIDTHS.map(
      (width, column) =>
        `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>` +
        (options.cellProperties?.(index, column) ?? '') +
        `${options.cellBorder ? cellBorders(options.cellBorder) : ''}</w:tcPr>` +
        (options.content?.(index, column) ??
          `<w:p><w:r><w:t>r${index}c${column}</w:t></w:r></w:p>`) +
        '</w:tc>'
    );
    const properties = `${options.rowProperties?.(index) ?? ''}${own ?? ''}`;
    return `<w:tr>${properties ? `<w:trPr>${properties}</w:trPr>` : ''}${cells.join('')}</w:tr>`;
  });
  const margins = SIDES.map((side) => `<w:${side} w:w="40" w:type="dxa"/>`).join('');
  return (
    `<w:tbl><w:tblPr>${options.style ? `<w:tblStyle w:val="${options.style}"/>` : ''}` +
    (options.bidi ? '<w:bidiVisual/>' : '') +
    `<w:tblW w:w="5200" w:type="dxa"/>${options.table ?? ''}` +
    (options.tableBorder ? tableBorders(options.tableBorder) : '') +
    `<w:tblLayout w:type="${options.autofit ? 'autofit' : 'fixed'}"/>` +
    `<w:tblCellMar>${margins}</w:tblCellMar></w:tblPr>` +
    `<w:tblGrid>${WIDTHS.map((width) => `<w:gridCol w:w="${width}"/>`).join('')}</w:tblGrid>` +
    `${rows.join('')}</w:tbl>`
  );
}

function partOf(options: Options): OoxmlPart {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${body(options)}<w:p/></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const styleCascade = buildStyleCascadeTable(
  read(
    `<w:styles xmlns:w="${W}">` +
      `<w:style w:type="table" w:styleId="ZeroStyle"><w:tblPr>${ZERO}</w:tblPr></w:style>` +
      `<w:style w:type="table" w:styleId="TenStyle"><w:tblPr>${TEN}</w:tblPr></w:style>` +
      '</w:styles>',
    '/word/styles.xml'
  ).root
);

const lay = (part: OoxmlPart, mode = 15, height = 600, extra: object = {}) =>
  layoutSemanticDocument(part, 0, {
    measurer: createFixedMeasurer(6, 12),
    geometry: { width: 400, height, margin: { top: 0, right: 0, bottom: 0, left: 40 } },
    compatibilityMode: mode,
    styleCascade,
    ...extra,
  });

const fragmentsOf = (layout: ReturnType<typeof lay>): TableFragmentRecord[] =>
  layout.pages.flatMap((page) =>
    page.fragments.filter((fragment): fragment is TableFragmentRecord => fragment.kind === 'table')
  );
const place = (options: Options, mode = 15) => fragmentsOf(lay(partOf(options), mode))[0]!;
const heightOf = (options: Options, mode = 15) => place(options, mode).box.height;
const geometry = (options: Options, mode = 15) => {
  const table = place(options, mode);
  return [table.box, table.rows.map((row) => [row.box, row.cells.map((cell) => cell.box)])];
};

const FORMS: readonly (readonly [string, Options])[] = [
  ['the table', { table: ZERO }],
  ['every row', { rows: ZERO }],
  ['the table and every row', { table: ZERO, rows: ZERO }],
];

const tableNode = (part: OoxmlPart) =>
  part.root.children
    .find((node) => node.kind === 'body')!
    .children.find((node) => node.kind === 'table')! as OoxmlElement;
const structureOf = (options: Options) =>
  readTableStructure(tableNode(partOf(options)), 360, 0, styleCascade)!;

// The line and the 2pt margins above and below it, from a table without borders.
const CONTENT = heightOf({}) / 4;

describe.each([11, 12, 14, 15])('explicit zero cell spacing in compatibility mode %d', (mode) => {
  for (const autofit of [false, true]) {
    const layoutName = autofit ? 'AutoFit' : 'fixed';

    test.each([
      [0.75, 6],
      [2, 16],
    ])(`every ${layoutName} cell keeps its own %dpt borders`, (width, cellBorder) => {
      const shared = 4 * CONTENT + 5 * width;
      expect(heightOf({ cellBorder, autofit }, mode)).toBeCloseTo(shared, 6);
      expect(heightOf({ cellBorder, autofit, table: NIL }, mode)).toBeCloseTo(shared, 6);
      const apart = 4 * (CONTENT + 2 * width);
      for (const [, form] of FORMS) {
        expect(heightOf({ ...form, cellBorder, autofit }, mode)).toBeCloseTo(apart, 6);
      }
      // Ten twips add one point at each of the five horizontal gaps.
      expect(heightOf({ table: TEN, cellBorder, autofit }, mode)).toBeCloseTo(apart + 5, 6);
    });

    test(`${layoutName} table borders frame the cells they box`, () => {
      const options = { tableBorder: 6, autofit };
      expect(heightOf(options, mode)).toBeCloseTo(4 * CONTENT + 5 * 0.75, 6);
      const apart = 4 * (CONTENT + 1.5) + 1.5;
      for (const [, form] of FORMS) {
        expect(heightOf({ ...form, ...options }, mode)).toBeCloseTo(apart, 6);
      }
      expect(heightOf({ table: TEN, ...options }, mode)).toBeCloseTo(apart + 5, 6);
    });
  }

  test('all three zero forms place the table alike', () => {
    const [first, ...others] = FORMS.map(([, form]) => geometry({ ...form, cellBorder: 16 }, mode));
    for (const other of others) expect(other).toEqual(first!);
  });
});

test('the cell boxes meet, keep their grid widths, and stay on the line of a narrow gap', () => {
  const cells = (table: string) => place({ table, cellBorder: 16 }).rows[0]!.cells;
  const zero = cells(ZERO).map((cell) => cell.box);
  expect(zero.map((box) => box.width)).toEqual([60, 120, 80]);
  expect(zero[1]!.x).toBeCloseTo(zero[0]!.x + zero[0]!.width, 6);
  expect(zero[2]!.x).toBeCloseTo(zero[1]!.x + zero[1]!.width, 6);
  // The first cell's left edge moves by a constant step for each added ten twips.
  const [ten, twenty] = [TEN, spacing('20', 'dxa')].map((value) => cells(value)[0]!.box.x);
  expect(zero[0]!.x).toBeCloseTo(2 * ten! - twenty!, 6);
  const rows = place({ table: ZERO, cellBorder: 16 }).rows;
  for (let index = 1; index < rows.length; index += 1) {
    const above = rows[index - 1]!.cells[0]!.box;
    expect(rows[index]!.cells[0]!.box.y).toBeCloseTo(above.y + above.height, 6);
  }
});

test('neighboring cells both draw their borders, inside their own boxes', () => {
  const sides = (options: Options) =>
    place({ ...options, cellBorder: 16 }).rows.flatMap((row) =>
      row.cells.map((cell) => (cell.borders?.strokes ?? []).map((stroke) => stroke.side).sort())
    );
  const whole = [...SIDES].sort();
  for (const [, form] of FORMS) {
    expect(sides(form)).toEqual(Array.from({ length: 12 }, () => whole));
  }
  expect(sides({ table: TEN })).toEqual(sides({ table: ZERO }));
  expect(sides({})).not.toEqual(sides({ table: ZERO }));
  const cell = place({ table: ZERO, cellBorder: 16 }).rows[0]!.cells[0]!;
  const right = cell.borders!.strokes!.find((stroke) => stroke.side === 'right')!;
  expect(right.x + right.width).toBeCloseTo(cell.box.width, 6);
});

test('the outer table borders draw one frame, and collapsed borders draw none', () => {
  const frame = (options: Options) =>
    spacedTableFrameBorders(place({ ...options, tableBorder: 6 }))?.strokes?.map((s) => s.side);
  expect(new Set(frame({ table: ZERO }))).toEqual(new Set(SIDES));
  expect(new Set(frame({ rows: ZERO }))).toEqual(new Set(SIDES));
  expect(frame({})).toBeUndefined();
  expect(frame({ table: NIL })).toBeUndefined();
});

test.each<[string, Options]>([
  ['nil on the table', { table: NIL }],
  ['nil on every row', { rows: NIL }],
  ['auto', { table: spacing('0', 'auto') }],
  ['pct', { table: spacing('0', 'pct') }],
  ['auto on every row', { rows: spacing('0', 'auto') }],
  ['an absent type', { table: spacing('0') }],
  ['an absent width', { table: '<w:tblCellSpacing w:type="dxa"/>' }],
  ['an invalid width', { table: spacing('0x', 'dxa') }],
  ['a negative width', { table: spacing('-10', 'dxa') }],
  ['an unknown type', { table: spacing('0', 'DXA') }],
  ['a zero in the table style', { style: 'ZeroStyle' }],
  ['a zero on some rows', { rows: [ZERO, ZERO, '', ZERO] }],
  ['a zero on the first row', { rows: [ZERO, '', '', ''] }],
  ['a zero beside nil rows', { rows: [ZERO, NIL, ZERO, ZERO] }],
  ['a zero beside positive rows', { rows: [ZERO, TEN, ZERO, ZERO] }],
])('%s keeps the collapsed borders', (_, options) => {
  expect(tableBordersCollapse(structureOf({ ...options, cellBorder: 16 }))).toBe(true);
  expect(geometry({ ...options, cellBorder: 16 })).toEqual(geometry({ cellBorder: 16 }));
});

test('a zero gap and separated borders stay two facts', () => {
  const zero = structureOf({ table: ZERO });
  expect(zero.cellSpacingPt).toBe(0);
  expect(tableBordersCollapse(zero)).toBe(false);
  expect(tableBordersCollapse(structureOf({ table: TEN }))).toBe(false);
  expect(tableBordersCollapse(structureOf({}))).toBe(true);
});

test('a zero on the table overrides the spacing of its style', () => {
  const direct = geometry({ style: 'TenStyle', table: ZERO, cellBorder: 16 });
  expect(direct).toEqual(geometry({ table: ZERO, cellBorder: 16 }));
  expect(geometry({ style: 'TenStyle', cellBorder: 16 })).toEqual(
    geometry({ table: TEN, cellBorder: 16 })
  );
});

test('a positive spacing on every row still applies under a zero on the table', () => {
  expect(geometry({ table: ZERO, rows: TEN, cellBorder: 16 })).toEqual(
    geometry({ rows: TEN, cellBorder: 16 })
  );
});

test('exact-height rows hold their borders inside the height of a row without borders', () => {
  const rowProperties = () => '<w:trHeight w:val="600" w:hRule="exact"/>';
  const height = place({ rowProperties }).rows[0]!.box.height;
  const { rows } = place({ table: ZERO, cellBorder: 16, rowProperties });
  for (const row of rows) {
    expect(row.box.height).toBeCloseTo(height, 6);
    expect(row.cells[0]!.box.height).toBeCloseTo(height, 6);
  }
  // Shared borders add the closing rule below the last row instead.
  const shared = place({ cellBorder: 16, rowProperties }).rows;
  expect(shared.at(-1)!.box.height).toBeCloseTo(height + 2, 6);
});

test('a vertical merge covers its rows and draws one whole box', () => {
  const table = place({
    table: ZERO,
    cellBorder: 16,
    cellProperties: (row, column) =>
      column === 0 && row < 2 ? `<w:vMerge${row === 0 ? ' w:val="restart"' : ''}/>` : '',
  });
  const [merged, beside] = table.rows[0]!.cells;
  const below = table.rows[1]!.cells.find((cell) => cell.gridColumn === 1)!;
  expect(merged!.rowSpan).toBe(2);
  expect(merged!.box.height).toBeCloseTo(beside!.box.height + below.box.height, 6);
  expect(new Set(merged!.borders!.strokes!.map((stroke) => stroke.side))).toEqual(new Set(SIDES));
});

test('a right-to-left table keeps the borders apart with no gap', () => {
  const options = { cellBorder: 16, bidi: true };
  expect(heightOf({ ...options, table: ZERO })).toBeCloseTo(4 * (CONTENT + 4), 6);
  expect(heightOf(options)).toBeCloseTo(4 * CONTENT + 10, 6);
  const boxes = place({ ...options, table: ZERO })
    .rows[0]!.cells.map((cell) => cell.box)
    .sort((a, b) => a.x - b.x);
  expect(boxes.map((box) => box.width)).toEqual([80, 120, 60]);
  expect(boxes[1]!.x).toBeCloseTo(boxes[0]!.x + boxes[0]!.width, 6);
});

test('a nested table decides for itself', () => {
  const nested = (table: string) =>
    '<w:tbl><w:tblPr><w:tblW w:w="1000" w:type="dxa"/>' +
    `${table}<w:tblLayout w:type="fixed"/></w:tblPr>` +
    '<w:tblGrid><w:gridCol w:w="1000"/></w:tblGrid>' +
    ['a', 'b']
      .map(
        (text) =>
          `<w:tr><w:tc><w:tcPr><w:tcW w:w="1000" w:type="dxa"/>${cellBorders(16)}</w:tcPr>` +
          `<w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc></w:tr>`
      )
      .join('') +
    '</w:tbl><w:p/>';
  const outer = (own: string, inner: string) =>
    heightOf({
      table: own,
      count: 1,
      content: (_, column) => (column === 1 ? nested(inner) : undefined),
    });
  // Two rows share three 2pt rules, or draw four of their own.
  expect(outer('', ZERO) - outer('', '')).toBeCloseTo(2, 6);
  expect(outer(ZERO, '')).toBeCloseTo(outer('', ''), 6);
});

test('a repeated header keeps its borders apart on every page', () => {
  const options: Options = {
    table: ZERO,
    cellBorder: 16,
    count: 14,
    rowProperties: (row) => (row === 0 ? '<w:tblHeader/>' : ''),
  };
  const fragments = fragmentsOf(lay(partOf(options), 15, 110));
  expect(fragments.length).toBeGreaterThan(1);
  for (const fragment of fragments) {
    expect(fragment.rows[0]!.cells[0]!.blocks).toHaveLength(1);
    expect(fragment.rows[0]!.isHeaderRepeat === true).toBe(fragment !== fragments[0]);
    for (const [index, row] of fragment.rows.entries()) {
      const box = row.cells[0]!.box;
      expect(box.height).toBeCloseTo(CONTENT + 4, 6);
      const above = fragment.rows[index - 1]?.cells[0]!.box;
      if (above) expect(box.y).toBeCloseTo(above.y + above.height, 6);
    }
  }
});

test.each<[string, Options]>([
  ['cell borders', { cellBorder: 16 }],
  ['table borders', { tableBorder: 16 }],
])('a table with %s breaks across pages without losing a border or a row', (_, borders) => {
  const options = { ...borders, table: ZERO, count: 14 };
  const fragments = fragmentsOf(lay(partOf(options), 15, 110));
  expect(fragments.length).toBeGreaterThan(1);
  expect(fragments.flatMap((fragment) => fragment.rows)).toHaveLength(14);
  const cellHeight = place(options).rows[1]!.cells[0]!.box.height;
  for (const fragment of fragments) {
    expect(fragment.box.y + fragment.box.height).toBeLessThanOrEqual(110 + 1e-6);
    for (const row of fragment.rows) {
      expect(row.cells[0]!.box.height).toBeCloseTo(cellHeight, 6);
    }
    const last = fragment.rows.at(-1)!.cells[0]!.box;
    expect(last.y + last.height).toBeLessThanOrEqual(fragment.box.y + fragment.box.height + 1e-6);
  }
});

test.each<[string, Options]>([
  ['the table', { table: ZERO }],
  ['every row', { rows: ZERO }],
])('edits to a table with a zero on %s match a cold layout', (_, form) => {
  for (const borders of [{ cellBorder: 16 }, { tableBorder: 16 }]) {
    for (const autofit of [false, true]) {
      const original = partOf({ ...form, ...borders, autofit, count: 14 });
      const warm = { session: createLayoutSession(), cache: createParagraphLayoutCache() };
      const first = lay(original, 15, 110, warm);
      expect(first.pages).toEqual(lay(original, 15, 110).pages);
      expect(lay(original, 15, 110, warm).pages).toEqual(first.pages);
      let part = original;
      for (const [index, text] of [
        [2, 'X'],
        [9, 'wrapping words '.repeat(6)],
        [2, 'Y'],
        [13, 'Z'],
      ] as const) {
        const structure = readTableStructure(tableNode(part), 360, 0, styleCascade)!;
        const paragraphId = structure.rows[index]!.cells[1]!.blocks[0]!.id;
        const edit = applyTreeOp(part, { op: 'insertText', paragraphId, offset: 0, text });
        if (!edit.ok) throw new Error(edit.reason);
        part = edit.part;
        expect(lay(part, 15, 110, warm).pages).toEqual(lay(part, 15, 110).pages);
      }
      expect(lay(original, 15, 110, warm).pages).toEqual(first.pages);
    }
  }
});

test('one layout session tells an omitted, a zero, and a positive spacing apart', () => {
  const warm = { session: createLayoutSession(), cache: createParagraphLayoutCache() };
  const parts = ['', ZERO, TEN, NIL, ZERO, ''].map((table) => partOf({ table, cellBorder: 16 }));
  for (const part of parts) {
    expect(lay(part, 15, 600, warm).pages).toEqual(lay(part).pages);
  }
});
