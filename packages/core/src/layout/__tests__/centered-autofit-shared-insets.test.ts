import { expect, test } from 'bun:test';
import { readOoxmlPart, serializeOoxmlPart, type OoxmlElement } from '@docx-editor.dev/core/store';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '../semantic-layout.ts';
import { readTableStructure } from '../semantic-table.ts';

// Compatibility mode 15, a centered w:jc (CT_JcTable, ECMA-376 Part 1 §17.4.28) and AutoFit
// w:tblLayout (CT_TblLayoutType, §17.4.52). A w:tblGrid column (CT_TblGrid, §17.4.48) that
// widens for a word takes the word and both margins (w:tblCellMar, CT_TblCellMar, §17.4.42).
// The simple side rules (w:tcBorders, CT_TcBorders, §17.4.66; w:tblBorders, CT_TblBorders,
// §17.4.38) stay centered on the grid lines, so they add nothing to the column.
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const ROOM = 468;
const GRID = [5750, 915, 915, 921] as const;
const GRID_PT = GRID.map((twips) => twips / 20);
const MARGIN = 108;
const MARGIN_PT = MARGIN / 20;
/** The fixed measurer's glyph width at 11pt, which each run states with `RUN_SIZE`. */
const GLYPH_PT = 6;
/** 11pt as half-points (w:sz, CT_HpsMeasure, §17.3.2.38). Without it the runs lay out at 10pt. */
const RUN_SIZE = '<w:rPr><w:sz w:val="22"/></w:rPr>';
const WORD = 'ABCDEF';
const WORD_COLUMN_PT = WORD.length * GLYPH_PT + 2 * MARGIN_PT;
/** The first cell has w:noWrap (CT_OnOff, §17.4.29), so its column keeps its w:tcW. */
const WIDENED = [GRID_PT[0]!, WORD_COLUMN_PT, WORD_COLUMN_PT, WORD_COLUMN_PT];

/** Border widths (`w:sz`) in eighths of a point. */
const INTERIOR = [2, 4, 8] as const;
const OUTER = [4, 8, 12, 16] as const;

interface Shape {
  readonly widthType?: 'auto' | 'dxa';
  readonly jc?: string;
  readonly inner?: number;
  readonly outer?: number;
  /** The table has no left outer rule. */
  readonly rightOnly?: boolean;
  /** State the side rules on each cell instead of on the table. */
  readonly cellBorders?: boolean;
  readonly rightStyle?: string;
  readonly fixed?: boolean;
  readonly word?: string;
  /** Table properties that come before `w:tblW`. */
  readonly lead?: string;
  /** Table properties that come after `w:jc`. */
  readonly spacing?: string;
}

function source(shape: Shape = {}) {
  const { widthType = 'dxa', jc = 'center', inner = 4, outer = 4, word = WORD } = shape;
  const { rightOnly = false, cellBorders = false, rightStyle = 'single', fixed = false } = shape;
  const edge = (side: string, sz: number, style = 'single') =>
    sz ? `<w:${side} w:val="${style}" w:sz="${sz}"/>` : `<w:${side} w:val="nil"/>`;
  const leftRule = rightOnly ? 0 : outer;
  const last = GRID.length - 1;
  const cell = (width: number, column: number) => {
    const sides =
      edge('left', column === 0 ? leftRule : inner) +
      edge('right', column === last ? outer : inner, column === last ? rightStyle : 'single');
    return (
      `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>` +
      `${cellBorders ? `<w:tcBorders>${sides}</w:tcBorders>` : ''}` +
      `${column === 0 ? '<w:noWrap/>' : ''}</w:tcPr>` +
      `<w:p><w:r>${RUN_SIZE}<w:t>${column === 0 ? 'Item' : word}</w:t></w:r></w:p></w:tc>`
    );
  };
  const tableBorders =
    edge('top', 4) +
    edge('left', leftRule) +
    edge('bottom', 4) +
    edge('right', outer, rightStyle) +
    edge('insideH', 4) +
    edge('insideV', inner);
  const total = GRID.reduce((sum, width) => sum + width, 0);
  const row = `<w:tr>${GRID.map(cell).join('')}</w:tr>`;
  const xml =
    `<w:tbl><w:tblPr>${shape.lead ?? ''}` +
    `<w:tblW w:w="${widthType === 'auto' ? 0 : total}" w:type="${widthType}"/>` +
    `<w:jc w:val="${jc}"/>${shape.spacing ?? ''}` +
    `${cellBorders ? '' : `<w:tblBorders>${tableBorders}</w:tblBorders>`}` +
    `<w:tblLayout w:type="${fixed ? 'fixed' : 'autofit'}"/><w:tblCellMar>` +
    `<w:left w:w="${MARGIN}" w:type="dxa"/><w:right w:w="${MARGIN}" w:type="dxa"/>` +
    `</w:tblCellMar></w:tblPr><w:tblGrid>` +
    GRID.map((width) => `<w:gridCol w:w="${width}"/>`).join('') +
    `</w:tblGrid>${row}${row}</w:tbl>`;
  const parsed = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${xml}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!parsed.ok) throw new Error(parsed.reason);
  const body = parsed.part.root.children.find((node) => node.kind === 'body')! as OoxmlElement;
  return { part: parsed.part, table: body.children[0]! as OoxmlElement };
}

function layout(
  part: ReturnType<typeof source>['part'],
  mode = 15,
  session = createLayoutSession(),
  room = ROOM
) {
  return layoutSemanticDocument(part, 0, {
    compatibilityMode: mode,
    measurer: createFixedMeasurer(GLYPH_PT, 12),
    session,
    geometry: {
      width: room + 72,
      height: 792,
      margin: { top: 36, right: 36, bottom: 36, left: 36 },
    },
  });
}

/** Each cell of each row: its width, line count, and text start from the cell's grid line. */
function cellsOf(result: ReturnType<typeof layout>) {
  const table = result.pages[0]!.fragments[0]!;
  if (table.kind !== 'table') throw new Error('Expected table');
  const rows = table.rows.map((row) =>
    row.cells.map((cell) => {
      const paragraph = cell.blocks[0]!;
      if (paragraph.kind !== 'paragraph') throw new Error('Expected paragraph');
      return {
        width: cell.box.width,
        lines: paragraph.lines.length,
        inset: paragraph.lines[0]!.box.x - cell.box.x,
      };
    })
  );
  return { width: table.box.width, rows };
}

function expectColumns(result: ReturnType<typeof layout>, expected: readonly number[]) {
  const { width, rows } = cellsOf(result);
  expect(width).toBeCloseTo(
    expected.reduce((sum, column) => sum + column, 0),
    6
  );
  expect(rows).toHaveLength(2);
  for (const cells of rows) {
    expect(cells).toHaveLength(expected.length);
    for (const [column, cell] of cells.entries()) {
      expect(cell.width).toBeCloseTo(expected[column]!, 6);
      expect(cell.lines).toBe(1);
    }
  }
  return rows;
}

const structure = (shape: Shape, mode = 15) =>
  readTableStructure(source(shape).table, ROOM, 0, undefined, 'proposed', undefined, mode)!;

for (const widthType of ['dxa', 'auto'] as const)
  for (const cellBorders of [false, true])
    test(`a centered ${widthType} AutoFit table widens by the word and margins with ${cellBorders ? 'cell' : 'table'} borders`, () => {
      for (const rightOnly of [false, true])
        for (const inner of INTERIOR)
          for (const outer of OUTER) {
            // One uniform rule around an automatic width is the case `autoOuterRulePt` covers.
            if (widthType === 'auto' && !rightOnly && inner === outer) continue;
            const { part } = source({ widthType, cellBorders, rightOnly, inner, outer });
            const before = serializeOoxmlPart(part);
            const rows = expectColumns(layout(part), WIDENED);
            for (const cells of rows)
              for (const cell of cells) expect(cell.inset).toBeCloseTo(MARGIN_PT, 6);
            expect(serializeOoxmlPart(part)).toBe(before);
          }
    });

test('a centered absolute-width table widens equally in modes 14 and 15', () => {
  for (const rightOnly of [false, true])
    for (const inner of INTERIOR)
      for (const outer of OUTER)
        expectColumns(layout(source({ rightOnly, inner, outer }).part, 14), WIDENED);
});

test('content that fits keeps the saved grid of a centered absolute-width table', () => {
  for (const outer of OUTER) expectColumns(layout(source({ outer, word: 'AB' }).part), GRID_PT);
});

test('a centered AutoFit table records that its shared grid lines hold', () => {
  for (const widthType of ['dxa', 'auto'] as const)
    for (const rightOnly of [false, true])
      for (const [inner, outer] of [
        [4, 4],
        [2, 16],
        [8, 4],
      ] as const) {
        const read = structure({ widthType, rightOnly, inner, outer });
        expect(read.sharedGridLinesHold).toBe(true);
        for (const row of read.rows)
          for (const cell of row.cells) expect(cell.centeredSideRules).toBe(true);
      }
});

test('a cell beside an outer border that is not simple keeps its own insets', () => {
  // ST_Border, §17.18.2: a dashed side is not a simple rule.
  const read = structure({ inner: 4, outer: 8, rightStyle: 'dashed' });
  for (const row of read.rows)
    expect(row.cells.map((cell) => cell.centeredSideRules)).toEqual([true, true, true, undefined]);
});

test('other mode 15 table shapes do not hold their shared grid lines', () => {
  // w:tblpPr is CT_TblPPr, §17.4.57.
  const position = '<w:tblpPr w:horzAnchor="text" w:vertAnchor="text" w:tblpX="1" w:tblpY="1"/>';
  for (const widthType of ['dxa', 'auto'] as const)
    for (const [inner, outer] of [
      [4, 4],
      [4, 16],
    ] as const)
      for (const shape of [
        { jc: 'left' },
        { jc: 'right' },
        { fixed: true },
        { lead: position },
        { lead: '<w:bidiVisual/>' },
        { spacing: '<w:tblCellSpacing w:w="20" w:type="dxa"/>' },
      ] satisfies Shape[])
        expect(
          structure({ widthType, inner, outer, ...shape }).sharedGridLinesHold
        ).toBeUndefined();
});

test('a retained session matches a fresh layout after mode and width changes', () => {
  for (const widthType of ['dxa', 'auto'] as const) {
    const { part } = source({ widthType, inner: 2, outer: 12 });
    const session = createLayoutSession();
    for (const [mode, room] of [
      [15, ROOM],
      [14, ROOM],
      [15, 340],
      [15, ROOM],
    ] as const)
      expect(layout(part, mode, session, room).pages).toEqual(
        layout(part, mode, createLayoutSession(), room).pages
      );
  }
});
