// The content of a centered floating table before compatibility mode 15.
//
// w:tblpPr (CT_TblPPr, ECMA-376 Part 1 §17.4.57) with w:tblpXSpec="center" (ST_XAlign,
// §22.9.2.18) centers the table on its w:horzAnchor (ST_HAnchor, §17.18.35). Captured tables in
// modes 12 and 14 center their content: the first cell's left inset against the smallest right
// inset of the cells that end a row, also with w:gridSpan (CT_DecimalNumber, §17.4.17) and
// w:vMerge (CT_VMerge, §17.4.84) cells. Each inset is the larger of the margin (w:tcMar, CT_TcMar, §17.4.68;
// w:tblCellMar, CT_TblCellMar, §17.4.42) and half the side rule (w:tblBorders, CT_TblBorders,
// §17.4.38; w:tcBorders, CT_TcBorders, §17.4.66). The standard does not define this inset.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlElement } from '@docx-editor.dev/core/store';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '../semantic-layout.ts';
import { readTableStructure } from '../semantic-table.ts';
import { positionedTableOriginX } from '../table-origin.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const COLUMN = 3233;
const GRID = (3 * COLUMN) / 20;
const PAGE = 595.3;
/** The left edge of the grid when the grid itself is centered. */
const CENTERED = (PAGE - GRID) / 2;
const POSITION = 'w:vertAnchor="text" w:horzAnchor="margin" w:tblpXSpec="center" w:tblpY="1"';

interface Shape {
  readonly position?: string;
  /** Default cell margins in twips. */
  readonly margin?: number;
  /** The direct cell margins in twips, by row and column. `undefined` states none. */
  readonly direct?: (row: number, column: number) => number | undefined;
  /** Side rules in eighths of a point. */
  readonly size?: number;
  readonly style?: string;
  readonly borders?: string;
  /** Extra `w:tcPr` children before the margins, by row and column. */
  readonly cell?: (row: number, column: number) => string;
  readonly extra?: string;
  readonly width?: string;
  readonly fixed?: boolean;
  readonly rows?: number;
  readonly rowXml?: string;
  /** Grid columns in twips, in place of three equal ones. */
  readonly grid?: readonly number[];
}

function document(shape: Shape) {
  const { margin = 0, size = 4, style = 'single', direct = () => undefined } = shape;
  const side = (name: string) => `<w:${name} w:val="${style}" w:sz="${size}" w:space="0"/>`;
  const cell = (row: number, column: number) => {
    const own = direct(row, column);
    return (
      `<w:tc><w:tcPr><w:tcW w:w="${COLUMN}" w:type="dxa"/>${shape.cell?.(row, column) ?? ''}` +
      (own === undefined
        ? ''
        : `<w:tcMar><w:left w:w="${own}" w:type="dxa"/><w:right w:w="${own}" w:type="dxa"/></w:tcMar>`) +
      `</w:tcPr><w:p><w:r><w:t>R${row}C${column}</w:t></w:r></w:p></w:tc>`
    );
  };
  const rows = Array.from(
    { length: shape.rows ?? 3 },
    (_, row) => `<w:tr>${[0, 1, 2].map((column) => cell(row, column)).join('')}</w:tr>`
  );
  const xml =
    `<w:tbl><w:tblPr><w:tblpPr ${shape.position ?? POSITION}/>` +
    `${shape.width ?? `<w:tblW w:w="${3 * COLUMN}" w:type="dxa"/>`}${shape.extra ?? ''}` +
    `<w:tblBorders>${shape.borders ?? side('left') + side('right') + side('insideV')}</w:tblBorders>` +
    (shape.fixed === false ? '' : '<w:tblLayout w:type="fixed"/>') +
    `<w:tblCellMar><w:left w:w="${margin}" w:type="dxa"/><w:right w:w="${margin}" w:type="dxa"/></w:tblCellMar>` +
    `</w:tblPr><w:tblGrid>${(shape.grid ?? [COLUMN, COLUMN, COLUMN]).map((column) => `<w:gridCol w:w="${column}"/>`).join('')}</w:tblGrid>` +
    `${rows.join('')}${shape.rowXml ?? ''}</w:tbl>`;
  const parsed = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${xml}<w:p><w:r><w:t>After</w:t></w:r></w:p></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.part;
}

const optionsFor = (mode?: number, height = 842) => ({
  measurer: createFixedMeasurer(6, 12),
  session: createLayoutSession(),
  geometry: {
    width: PAGE,
    height,
    margin: { top: 72, right: 90, bottom: 72, left: 90 },
  },
  ...(mode === undefined ? {} : { compatibilityMode: mode }),
});
const tablesOf = (shape: Shape, mode?: number, height?: number) =>
  layoutSemanticDocument(document(shape), 0, optionsFor(mode, height))
    .pages.flatMap((page) => page.fragments)
    .flatMap((fragment) => (fragment.kind === 'table' ? [fragment] : []));
function render(shape: Shape, mode: number | undefined = 14) {
  const table = tablesOf(shape, mode)[0]!;
  const label = table.rows[0]!.cells[0]!.blocks[0]!;
  if (label.kind !== 'paragraph') throw new Error('Expected a paragraph');
  return {
    left: table.box.x + 90,
    width: table.box.width,
    cells: table.rows.map((row) => row.cells.map((cell) => cell.box.width)),
    text: label.lines[0]!.spans[0]!.box.x + 90,
  };
}

const frames = {
  text: { left: 90, width: PAGE - 180 },
  margin: { left: 90, width: PAGE - 180 },
  page: { left: 0, width: PAGE },
};
function structure(shape: Shape, mode: number | undefined) {
  const body = document(shape).root.children.find((node) => node.kind === 'body') as OoxmlElement;
  const table = body.children[0] as OoxmlElement;
  return readTableStructure(table, PAGE - 180, 0, undefined, 'proposed', undefined, mode)!;
}
const originOf = (shape: Shape, mode: number | undefined = 14) =>
  positionedTableOriginX(structure(shape, mode), frames, mode);

/** Direct margins everywhere except one cell of the second row. */
const except = (column: number, margin: number) => (row: number, at: number) =>
  row === 1 && at === column ? undefined : margin;

// Each case gives the content insets and the captured page x of the first label.
const CAPTURED: readonly (readonly [string, Shape, number, number, number])[] = [
  ['3pt margins except the last cell of row 2', { direct: except(2, 60) }, 3, 0.25, 56.88],
  ['9pt margins except the last cell of row 2', { direct: except(2, 180) }, 9, 0.25, 59.76],
  ['3pt margins on every cell', { direct: () => 60 }, 3, 3, 58.08],
  ['3pt margins except the first cell of row 2', { direct: except(0, 60) }, 3, 3, 58.08],
  ['3pt margins on row 1 only', { direct: (row) => (row === 0 ? 60 : undefined) }, 3, 0.25, 56.88],
  [
    '3pt margins on row 3 only',
    { direct: (row) => (row === 2 ? 60 : undefined) },
    0.25,
    0.25,
    55.44,
  ],
  ['3pt margins on column 1 only', { direct: (_, at) => (at ? undefined : 60) }, 3, 0.25, 56.88],
  [
    '3pt margins on column 3 only',
    { direct: (_, at) => (at === 2 ? 60 : undefined) },
    0.25,
    3,
    56.88,
  ],
  ['a 9pt default on the last cell of row 2', { margin: 180, direct: except(2, 60) }, 3, 3, 58.08],
  ['1.5pt rules', { size: 12, direct: except(2, 60) }, 3, 0.75, 57.12],
];

describe('legacy centered floating tables center their content', () => {
  test.each(CAPTURED)('%s', (_name, shape, leading, trailing, captured) => {
    const { left, width, cells, text } = render(shape);
    expect(left).toBeCloseTo(CENTERED + (trailing - leading) / 2, 5);
    expect(text).toBeCloseTo(left + leading, 5);
    expect(Math.abs(text - captured)).toBeLessThan(0.13);
    // Only the origin moves. The grid keeps its columns.
    expect(width).toBeCloseTo(GRID, 5);
    for (const row of cells) for (const column of row) expect(column).toBeCloseTo(COLUMN / 20, 5);
  });

  test('margin and page anchors agree, and mode 15 keeps the grid centered', () => {
    for (const horizontal of ['margin', 'page']) {
      const position = POSITION.replace('margin', horizontal);
      for (const [, shape, leading, trailing] of CAPTURED) {
        const at = (mode: number | undefined) => originOf({ ...shape, position }, mode);
        for (const mode of [undefined, 12, 14])
          expect(at(mode)).toBeCloseTo(CENTERED + (trailing - leading) / 2, 5);
        expect(at(15)).toBeCloseTo(CENTERED, 5);
      }
    }
  });

  test('a nil or absent side takes its margin alone', () => {
    // The last cell of row 2 has no margin, so without a rule its inset is zero.
    const nil = (row: number, column: number) =>
      row === 1 && column === 2 ? '<w:tcBorders><w:right w:val="nil"/></w:tcBorders>' : '';
    const direct = except(2, 60);
    expect(originOf({ direct, cell: nil })).toBeCloseTo(CENTERED - 1.5, 5);
    expect(originOf({ direct, borders: '' })).toBeCloseTo(CENTERED - 1.5, 5);
    expect(originOf({ direct: () => 60, borders: '' })).toBeCloseTo(CENTERED, 5);
  });
});

// A 484.95pt grid of six columns on the same page, with captured output in modes 12 and 14.
describe('merged cells center their content the same way', () => {
  const SPANS = [
    [1, 1, 2, 2],
    [1, 3, 2],
    [1, 2, 1, 2],
  ];
  /** Three 0.5pt-ruled rows. `margins` gives the left and right cell margins in twips. */
  function merged(shape: {
    readonly spans?: readonly (readonly number[])[];
    readonly margins?: (row: number, last: boolean) => number;
    readonly merge?: (row: number, last: boolean, index: number) => string;
    readonly position?: string;
    readonly properties?: string;
    readonly width?: string;
    readonly exception?: string;
  }): Shape {
    const spans = shape.spans ?? SPANS;
    const margins = shape.margins ?? ((row, last) => (row === 1 && last ? 0 : 60));
    const rows = spans.map((cells, row) => {
      const xml = cells.map((span, index) => {
        const last = index === cells.length - 1;
        const margin = margins(row, last);
        return (
          `<w:tc><w:tcPr><w:gridSpan w:val="${span}"/>${shape.merge?.(row, last, index) ?? ''}` +
          `<w:tcMar><w:left w:w="${margin}" w:type="dxa"/><w:right w:w="${margin}" w:type="dxa"/></w:tcMar>` +
          `</w:tcPr><w:p><w:r><w:t>R${row}C${index}</w:t></w:r></w:p></w:tc>`
        );
      });
      return `<w:tr>${shape.exception ?? ''}${xml.join('')}</w:tr>`;
    });
    return {
      rows: 0,
      grid: [1616, 1617, 1616, 1617, 1616, 1617],
      rowXml: rows.join(''),
      extra: shape.properties,
      ...(shape.width === undefined ? {} : { width: shape.width }),
      ...(shape.position === undefined ? {} : { position: shape.position }),
    };
  }
  const restart = '<w:vMerge w:val="restart"/>';
  const AUTO = '<w:tblW w:w="0" w:type="auto"/>';
  const CENTER = '<w:jc w:val="center"/>';
  const PAGES = 'w:vertAnchor="page" w:horzAnchor="page" w:tblpXSpec="center" w:tblpY="1441"';
  const EXCEPTION = `<w:tblPrEx>${CENTER}</w:tblPrEx>`;

  test.each<readonly [string, Shape]>([
    ['column spans', merged({})],
    ['a leading span', merged({ spans: [[2, 2, 2], [3, 1, 2], SPANS[2]!] })],
    [
      'a merge in the first column',
      merged({ merge: (row, _, index) => (index ? '' : row ? '<w:vMerge/>' : restart) }),
    ],
    ['an automatic width', merged({ width: AUTO })],
    ['a centered table alignment', merged({ properties: CENTER })],
    ['page anchors', merged({ position: PAGES })],
    ['table property exceptions', merged({ exception: EXCEPTION })],
    ['all of them', merged({ width: AUTO, properties: CENTER, position: PAGES })],
  ])('%s', (_name, shape) => {
    for (const mode of [12, 14]) {
      const { left, width, text } = render(shape, mode);
      expect(left).toBeCloseTo(CENTERED - 1.375, 5);
      // An automatic width keeps the half rule beside the margin, as `legacyFloatSharesGrid` says.
      expect(text).toBeCloseTo(left + (shape.width === AUTO ? 3.25 : 3), 5);
      expect(Math.abs(text - 56.88)).toBeLessThan(0.5);
      expect(width).toBeCloseTo(GRID, 5);
    }
    expect(originOf(shape, 15)).toBeCloseTo(CENTERED, 5);
  });

  test('a vertical merge counts once, by the cell that starts it', () => {
    // The last column holds one merge. Its continuations have no margin, and do not count.
    const continued = merged({
      margins: (row, last) => (row > 0 && last ? 0 : 60),
      merge: (row, last) => (last ? (row ? '<w:vMerge/>' : restart) : ''),
    });
    expect(originOf(continued)).toBeCloseTo(CENTERED, 5);
    // Without the margin on the starting cell, that cell sets the trailing inset.
    const started = merged({
      margins: (row, last) => (row === 0 && last ? 0 : 60),
      merge: (row, last) => (last ? (row ? '<w:vMerge/>' : restart) : ''),
    });
    expect(originOf(started)).toBeCloseTo(CENTERED - 1.375, 5);
  });

  test('a table indent or a right alignment keeps the grid centered', () => {
    const plain = (row: Parameters<typeof merged>[0]) => {
      expect(originOf(merged(row))).toBeCloseTo(originOf(merged({ ...row, margins: () => 60 })), 5);
    };
    plain({ properties: '<w:tblInd w:w="100" w:type="dxa"/>' });
    plain({ properties: '<w:jc w:val="right"/>' });
  });
});

describe('floating tables without captured output keep their grid centered', () => {
  const direct = except(2, 60);
  const unchanged: readonly (readonly [string, Shape])[] = [
    ['a text horizontal anchor', { position: POSITION.replace('margin', 'text') }],
    ['a margin vertical anchor', { position: POSITION.replace('="text"', '="margin"') }],
    ['AutoFit layout', { fixed: false }],
    ['a right table alignment', { extra: '<w:jc w:val="right"/>' }],
    ['a table indent', { extra: '<w:tblInd w:w="100" w:type="dxa"/>' }],
    ['right-to-left columns', { extra: '<w:bidiVisual/>' }],
    ['cell spacing', { extra: '<w:tblCellSpacing w:w="20" w:type="dxa"/>' }],
    ['dashed rules', { style: 'dashed' }],
    ['a skipped column', { rowXml: '<w:tr><w:tc><w:p/></w:tc><w:tc><w:p/></w:tc></w:tr>' }],
    [
      'a merged cell before a skipped column',
      { rowXml: '<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p/></w:tc></w:tr>' },
    ],
  ];
  test.each(unchanged)('%s', (_name, shape) => {
    // These tables do not depend on the direct margins at all.
    expect(originOf({ direct, ...shape })).toBeCloseTo(originOf({ ...shape }), 5);
  });

  test('a percentage width keeps the grid centered', () => {
    // The cell margins change this grid's width, so compare its center.
    const shape = { direct, width: '<w:tblW w:w="4000" w:type="pct"/>' };
    const { columnWidthsPt } = structure(shape, 14);
    const width = columnWidthsPt.reduce((sum, column) => sum + column, 0);
    expect(originOf(shape) + width / 2).toBeCloseTo(PAGE / 2, 5);
  });

  test('other alignments and offsets keep their edges', () => {
    const at = (spec: string) =>
      originOf({ direct, position: POSITION.replace('w:tblpXSpec="center"', spec) });
    expect(at('w:tblpXSpec="left"')).toBeCloseTo(87, 5);
    expect(at('w:tblpX="1"')).toBeCloseTo(87, 5);
  });
});

test('page breaks and repeated reads reuse one walk of the rows', () => {
  const read = structure({ direct: except(2, 60) }, 14);
  let walks = 0;
  const rows = new Proxy(read.rows, {
    get(target, key) {
      if (key === Symbol.iterator) walks += 1;
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const counted = { ...read, rows };
  for (let ask = 0; ask < 5; ask += 1)
    expect(positionedTableOriginX(counted, frames, 14)).toBeCloseTo(CENTERED - 1.375, 5);
  expect(walks).toBe(1);
});

test('every fragment of a broken table starts at the same origin', () => {
  const fragments = tablesOf({ direct: except(2, 60), rows: 40 }, 14, 400);
  expect(fragments.length).toBeGreaterThan(1);
  for (const fragment of fragments) expect(fragment.box.x + 90).toBeCloseTo(CENTERED - 1.375, 5);
});
