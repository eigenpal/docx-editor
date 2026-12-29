import { expect, test } from 'bun:test';
import { readOoxmlPart, serializeOoxmlPart, type OoxmlElement } from '@docx-editor.dev/core/store';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '../semantic-layout.ts';
import { readTableStructure } from '../semantic-table.ts';

// Reference documents in mode 15 with a centered w:jc (CT_JcTable, ECMA-376 Part 1 §17.4.28)
// and a dxa or auto w:tblW (CT_TblWidth, §17.4.63). A cell whose two w:tcBorders sides
// (CT_TcBorders, §17.4.66) differ in width starts its text one w:tblCellMar (CT_TblCellMar,
// §17.4.42) from the grid line, exactly as a cell with equal sides does.
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const ROOM = 540;

interface Shape {
  readonly left?: number;
  readonly right?: number;
  readonly margin?: number;
  readonly grid?: readonly [number, number];
  readonly fixed?: boolean;
  readonly widthType?: 'auto' | 'dxa';
  readonly spanned?: boolean;
  readonly openFirst?: boolean;
  readonly rightStyle?: string;
  readonly extra?: string;
}

function source(shape: Shape = {}) {
  const { left = 4, right = 4, margin = 108, grid = [5400, 5400], fixed = false } = shape;
  const { widthType = 'auto', spanned = true, openFirst = true, rightStyle = 'single' } = shape;
  const total = grid[0] + grid[1];
  const edge = (side: string, sz: number, style = 'single') =>
    sz ? `<w:${side} w:val="${style}" w:sz="${sz}"/>` : `<w:${side} w:val="nil"/>`;
  const cell = (text: string, width: number, span = 1, sides = '') =>
    `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/><w:gridSpan w:val="${span}"/>` +
    `${sides ? `<w:tcBorders>${sides}</w:tcBorders>` : ''}</w:tcPr>` +
    `<w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  const sides = edge('left', left) + edge('right', right, rightStyle);
  const rows = [
    openFirst ? cell('Head', total, 2, edge('left', 0) + edge('right', 0)) : '',
    cell('A', grid[0]) + cell('B', grid[1]),
    spanned ? cell('Last', total, 2, sides) : cell('Last', grid[0], 1, sides) + cell('', grid[1]),
  ];
  const xml =
    `<w:tbl><w:tblPr><w:tblW w:w="${widthType === 'auto' ? 0 : total}" w:type="${widthType}"/>` +
    `<w:jc w:val="center"/>${shape.extra ?? ''}<w:tblBorders>` +
    ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((s) => edge(s, 4)).join('') +
    `</w:tblBorders><w:tblLayout w:type="${fixed ? 'fixed' : 'autofit'}"/><w:tblCellMar>` +
    `<w:left w:w="${margin}" w:type="dxa"/><w:right w:w="${margin}" w:type="dxa"/></w:tblCellMar>` +
    `</w:tblPr><w:tblGrid><w:gridCol w:w="${grid[0]}"/><w:gridCol w:w="${grid[1]}"/></w:tblGrid>` +
    `${rows.map((row) => row && `<w:tr>${row}</w:tr>`).join('')}</w:tbl>`;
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
  width = ROOM + 72
) {
  return layoutSemanticDocument(part, 0, {
    compatibilityMode: mode,
    measurer: createFixedMeasurer(6, 12),
    session,
    geometry: { width, height: 792, margin: { top: 36, right: 36, bottom: 36, left: 36 } },
  });
}

/** The last row of the table: its text edges, and the stroke centers of its first cell. */
function lastRow(result: ReturnType<typeof layout>) {
  const table = result.pages[0]!.fragments[0]!;
  if (table.kind !== 'table') throw new Error('Expected table');
  const cell = table.rows.at(-1)!.cells[0]!;
  const paragraph = cell.blocks[0]!;
  if (paragraph.kind !== 'paragraph') throw new Error('Expected paragraph');
  const line = paragraph.lines[0]!.box;
  const center = (side: 'left' | 'right') => {
    const stroke = cell.borders!.strokes!.find((edge) => edge.side === side)!;
    return stroke.x + stroke.width / 2;
  };
  return {
    table: table.box,
    cell: cell.box,
    text: line.x,
    end: line.x + line.width,
    left: center('left'),
    right: center('right'),
  };
}

const PAIRS = [
  [4, 2],
  [2, 4],
  [4, 8],
  [16, 4],
  [8, 24],
  [24, 8],
] as const;

for (const widthType of ['auto', 'dxa'] as const)
  for (const fixed of [false, true])
    test(`a centered ${widthType} ${fixed ? 'fixed' : 'AutoFit'} table keeps text aligned beside unequal side borders`, () => {
      for (const grid of [
        [5400, 5400],
        [590, 10210],
        [4200, 4200],
      ] as const)
        for (const spanned of [true, false])
          for (const openFirst of [true, false])
            for (const margin of [108, 180]) {
              const shape = { widthType, fixed, grid, spanned, openFirst, margin };
              const equal = lastRow(layout(source(shape).part));
              expect(equal.text - equal.cell.x).toBeCloseTo(margin / 20, 6);
              for (const [left, right] of PAIRS) {
                const { part } = source({ ...shape, left, right });
                const before = serializeOoxmlPart(part);
                const row = lastRow(layout(part));
                expect(row.text - row.cell.x).toBeCloseTo(margin / 20, 6);
                expect(row.cell.x + row.cell.width - row.end).toBeCloseTo(margin / 20, 6);
                // Without the open first row, equal borders on every cell can also narrow an
                // automatic AutoFit grid (`autoWidthOuterRulePt`), so only the insets compare.
                if (openFirst) {
                  expect(row.table).toEqual(equal.table);
                  expect(row.text).toBeCloseTo(equal.text, 6);
                }
                // Each stroke centers on its grid line, whatever its width.
                expect(row.left).toBeCloseTo(0, 6);
                expect(row.right).toBeCloseTo(row.cell.width, 6);
                expect(serializeOoxmlPart(part)).toBe(before);
              }
            }
    });

test('the measured full-width table starts its text 5.4pt inside the grid', () => {
  for (const [left, right] of PAIRS) {
    const row = lastRow(layout(source({ left, right }).part));
    expect(row.table.x).toBeCloseTo(0, 6);
    expect(row.table.width).toBeCloseTo(ROOM, 6);
    expect(row.text).toBeCloseTo(5.4, 6);
  }
});

test('half of a wide border still clears the text when the cell margin is narrower', () => {
  const row = lastRow(layout(source({ left: 24, right: 8, margin: 0, fixed: true }).part));
  expect(row.text - row.cell.x).toBeCloseTo(1.5, 6);
  expect(row.cell.x + row.cell.width - row.end).toBeCloseTo(0.5, 6);
});

test('a retained session matches a fresh layout after mode and width changes', () => {
  const { part } = source({ left: 24, right: 8 });
  const session = createLayoutSession();
  for (const [mode, width] of [
    [15, 612],
    [14, 612],
    [15, 400],
    [15, 612],
  ] as const)
    expect(layout(part, mode, session, width).pages).toEqual(
      layout(part, mode, createLayoutSession(), width).pages
    );
});

test('other border styles and table shapes keep their earlier insets', () => {
  const position = '<w:tblpPr w:horzAnchor="text" w:vertAnchor="text" w:tblpX="1" w:tblpY="1"/>';
  for (const shape of [
    // ST_Border, §17.18.2: a dashed side is not a simple rule.
    { rightStyle: 'dashed' },
    { extra: '<w:bidiVisual/>' },
    { extra: '<w:tblCellSpacing w:w="20" w:type="dxa"/>' },
    { extra: position },
  ] satisfies Shape[]) {
    const { table } = source({ left: 4, right: 16, widthType: 'dxa', ...shape });
    const read = readTableStructure(table, ROOM, 0, undefined, 'proposed', undefined, 15)!;
    const cell = read.rows.at(-1)!.cells[0]!;
    expect(cell.centeredSideRules).toBeUndefined();
    expect(cell.centeredSidePaint).toBeUndefined();
  }
});
