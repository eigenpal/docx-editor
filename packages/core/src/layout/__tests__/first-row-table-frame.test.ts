import { expect, test } from 'bun:test';
import { readOoxmlPart, serializeOoxmlPart, type OoxmlElement } from '@docx-editor.dev/core/store';
import { firstRowFrameRulePt } from '../first-row-table-frame.ts';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '../semantic-layout.ts';
import { readTableStructure, type SemanticTableRow } from '../semantic-table.ts';

// In mode 15, a left-aligned AutoFit table (w:tblLayout, CT_TblLayoutType, ECMA-376 Part 1
// §17.4.52) with an automatic w:tblW (CT_TblWidth, §17.4.63) takes its frame from the outer
// rules of its first row. The w:tcBorders (CT_TcBorders, §17.4.66) of a later row leave the
// shared w:tblGrid (CT_TblGrid, §17.4.48) in place.
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const TEXT_PT = 468;
const single = (sz: number) => `w:val="single" w:sz="${sz}"`;
const NIL = 'w:val="nil"';
const BAND = 'w:val="thinThickSmallGap" w:sz="18"';
const DASHED = 'w:val="dashed" w:sz="12"';

interface Cell {
  readonly text: string;
  readonly jc?: string;
  readonly left?: string;
  readonly right?: string;
  readonly span?: number;
  readonly before?: number;
}
interface Table {
  readonly cols: readonly number[];
  readonly rows: readonly (readonly Cell[])[];
  readonly sz?: number;
  readonly width?: string;
  readonly properties?: string;
}

function table({ cols, rows, sz = 4, width = 'w:w="0" w:type="auto"', properties = '' }: Table) {
  const side = (name: string, value?: string) => (value ? `<w:${name} ${value}/>` : '');
  const cell = (cell: Cell, column: number) =>
    `<w:tc><w:tcPr><w:tcW w:w="${cols[column]! * (cell.span ?? 1)}" w:type="dxa"/>` +
    `${cell.span ? `<w:gridSpan w:val="${cell.span}"/>` : ''}` +
    `<w:tcBorders>${side('left', cell.left)}${side('right', cell.right)}</w:tcBorders></w:tcPr>` +
    `<w:p><w:pPr><w:jc w:val="${cell.jc ?? 'left'}"/></w:pPr><w:r><w:t>${cell.text}</w:t></w:r></w:p></w:tc>`;
  const row = (cells: readonly Cell[]) =>
    `<w:tr>${cells[0]?.before ? `<w:trPr><w:gridBefore w:val="${cells[0].before}"/></w:trPr>` : ''}` +
    `${cells.map(cell).join('')}</w:tr>`;
  const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map((name) => side(name, single(sz)))
    .join('');
  return (
    `<w:tbl><w:tblPr><w:tblW ${width}/>${properties}<w:tblBorders>${borders}</w:tblBorders>` +
    '<w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar>' +
    `</w:tblPr><w:tblGrid>${cols.map((col) => `<w:gridCol w:w="${col}"/>`).join('')}</w:tblGrid>` +
    `${rows.map(row).join('')}</w:tbl>`
  );
}
function parse(xml: string) {
  const parsed = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${xml}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.part;
}
type Part = ReturnType<typeof parse>;

function structure(part: Part, mode = 15, depth = 0) {
  const body = part.root.children.find((node) => node.kind === 'body') as OoxmlElement;
  const source = body.children[0] as OoxmlElement;
  return readTableStructure(source, TEXT_PT, depth, undefined, 'proposed', undefined, mode)!;
}
function layout(part: Part, width = TEXT_PT, session = createLayoutSession()) {
  return layoutSemanticDocument(part, 0, {
    compatibilityMode: 15,
    measurer: createFixedMeasurer(6, 12),
    session,
    geometry: { width, height: 700, margin: { top: 0, right: 0, bottom: 0, left: 0 } },
  });
}
function placed(result: ReturnType<typeof layout>) {
  const fragment = result.pages[0]!.fragments[0]!;
  if (fragment.kind !== 'table') throw new Error('Expected a table');
  return fragment;
}
function lines(fragment: ReturnType<typeof placed>, row: number, cell: number) {
  const block = fragment.rows[row]!.cells[cell]!.blocks[0]!;
  if (block.kind !== 'paragraph') throw new Error('Expected a paragraph');
  return block.lines;
}
/** The space from the text column to the left and right labels of every row. */
function labelInsets(fragment: ReturnType<typeof placed>) {
  return fragment.rows.map((_, row) => {
    const left = lines(fragment, row, 0)[0]!.spans[0]!.box;
    const right = lines(fragment, row, 1)[0]!.spans.at(-1)!.box;
    return [left.x, TEXT_PT - right.x - right.width];
  });
}

/** Three rows of two equal columns, with the outer sides of each row stated by `edges`. */
function labels(
  edges: readonly (string | undefined)[],
  totalPt: number,
  more: Partial<Table> = {}
) {
  return parse(
    table({
      cols: [totalPt * 10, totalPt * 10],
      rows: edges.map((edge) => [
        { text: 'Left', left: edge },
        { text: 'Right', jc: 'right', right: edge },
      ]),
      ...more,
    })
  );
}

for (const totalPt of [468, 500]) {
  for (const [name, edge] of [
    ['cleared', NIL],
    ['2pt', single(16)],
    ['3pt', single(24)],
    ['thin and thick', BAND],
  ] as const) {
    test(`a later row with ${name} outer borders keeps the ${totalPt}pt grid of the first row`, () => {
      const uniform = placed(layout(labels([undefined, undefined, undefined], totalPt)));
      expect(uniform.box.width).toBeCloseTo(467.5, 6);
      for (const edges of [
        [undefined, edge, undefined],
        [undefined, undefined, edge],
      ]) {
        const mixed = placed(layout(labels(edges, totalPt)));
        expect(mixed.box.x).toBeCloseTo(0.25, 6);
        expect(mixed.box.width).toBeCloseTo(467.5, 6);
        for (const [left, right] of labelInsets(mixed)) {
          expect(left).toBeCloseTo(5.65, 6);
          expect(right).toBeCloseTo(5.65, 6);
        }
        expect(labelInsets(mixed)).toEqual(labelInsets(uniform));
      }
    });
  }

  test(`a wider first-row border sizes and places every row of a ${totalPt}pt grid`, () => {
    const fragment = placed(layout(labels([single(16), undefined, undefined], totalPt)));
    expect(fragment.box.x).toBeCloseTo(1, 6);
    expect(fragment.box.width).toBeCloseTo(466, 6);
    for (const [left, right] of labelInsets(fragment)) {
      expect(left).toBeCloseTo(6.4, 6);
      expect(right).toBeCloseTo(6.4, 6);
    }
  });
}

test('each row paints its own borders on the shared grid', () => {
  const part = labels([undefined, NIL, single(24)], 468);
  const before = serializeOoxmlPart(part);
  const fragment = placed(layout(part));
  const strokes = fragment.rows.map((row) =>
    row.cells[0]!.borders?.strokes?.find((stroke) => stroke.side === 'left')
  );
  expect(strokes.map((stroke) => stroke?.width)).toEqual([0.5, undefined, 3]);
  // Each stroke centers on the first grid line, at 0.25pt.
  expect(fragment.box.x + strokes[0]!.x + 0.25).toBeCloseTo(0.25, 6);
  expect(fragment.box.x + strokes[2]!.x + 1.5).toBeCloseTo(0.25, 6);
  expect(serializeOoxmlPart(part)).toBe(before);
});

test('a merged first-row cell keeps its last word when a lower row has complex borders', () => {
  // Three 102pt columns in a 306pt text column. The merged cell needs 190.9pt. It has 191.2pt
  // when the 3pt frame comes out of the grid, and 190.2pt when it does not.
  const text = `${'a'.repeat(17)} ${'b'.repeat(17)}`;
  const part = (lower: string | undefined) =>
    parse(
      table({
        cols: [2040, 2040, 2040],
        sz: 24,
        rows: [
          [{ text, span: 2 }, { text: 'C' }],
          [{ text: 'A', left: lower }, { text: 'B' }, { text: 'C', right: lower }],
          [{ text: 'All', span: 3, left: lower, right: lower }],
        ],
      })
    );
  for (const lower of [undefined, DASHED, BAND, NIL]) {
    const fragment = placed(layout(part(lower), 306));
    expect(fragment.box.x).toBeCloseTo(1.5, 6);
    expect(fragment.box.width).toBeCloseTo(303, 6);
    expect(lines(fragment, 0, 0)).toHaveLength(1);
  }
});

test('a table that fits its text column keeps its width and the first-row offset', () => {
  for (const [first, offset] of [
    [undefined, 0.25],
    [single(16), 1],
  ] as const) {
    const fragment = placed(layout(labels([first, NIL, single(24)], 350)));
    expect(fragment.box.x).toBeCloseTo(offset, 6);
    expect(fragment.box.width).toBeCloseTo(350, 6);
  }
});

test('a retained session matches a fresh layout when the text column changes', () => {
  const part = labels([undefined, single(24), NIL], 468);
  const session = createLayoutSession();
  for (const width of [468, 400, 600, 468])
    expect(layout(part, width, session).pages).toEqual(layout(part, width).pages);
});

test('other table shapes do not take the first-row frame', () => {
  const edges = [undefined, single(24), undefined];
  const rule = (part: Part, mode = 15, depth = 0) => structure(part, mode, depth).autoOuterRulePt;
  expect(rule(labels(edges, 468))).toBe(0.5);
  expect(rule(labels(edges, 468), 14)).toBeUndefined();
  expect(rule(labels(edges, 468), 15, 1)).toBeUndefined();
  for (const width of ['w:w="9360" w:type="dxa"', 'w:w="5000" w:type="pct"'])
    expect(rule(labels(edges, 468, { width }))).toBeUndefined();
  for (const properties of [
    '<w:tblLayout w:type="fixed"/>',
    '<w:bidiVisual/>',
    '<w:jc w:val="center"/>',
    '<w:jc w:val="right"/>',
    '<w:tblCellSpacing w:w="20" w:type="dxa"/>',
    '<w:tblpPr w:horzAnchor="margin" w:vertAnchor="text" w:tblpX="1" w:tblpY="1"/>',
  ])
    expect(rule(labels(edges, 468, { properties }))).toBeUndefined();
  // A first row that is cleared, complex, or unequal gives no frame.
  for (const first of [NIL, BAND, DASHED])
    expect(rule(labels([first, undefined, undefined], 468))).toBeUndefined();
  const pair = [{ text: 'A' }, { text: 'B' }];
  const rows = (...all: (readonly Cell[])[]) => parse(table({ cols: [4680, 4680], rows: all }));
  expect(rule(rows([{ text: 'A' }, { text: 'B', right: single(16) }], pair))).toBeUndefined();
  // Nor does a table with a row that skips a grid column.
  expect(rule(rows(pair, [{ text: 'B', before: 1, left: single(24) }]))).toBeUndefined();
});

test('repeated reads of the first-row frame do not read the borders again', () => {
  let reads = 0;
  const borders = (widthPt: number) => ({
    get left() {
      reads += 1;
      return { state: 'edge', style: 'single', color: null, widthPt };
    },
    get right() {
      reads += 1;
      return { state: 'edge', style: 'single', color: null, widthPt };
    },
  });
  const rows = [1, 3, 1].map((widthPt) => ({
    cells: [0, 1].map((gridColumn) => ({ gridColumn, gridSpan: 1, borders: borders(widthPt) })),
  })) as unknown as readonly SemanticTableRow[];
  expect(firstRowFrameRulePt(rows, 2)).toBe(1);
  reads = 0;
  expect(firstRowFrameRulePt(rows, 2)).toBe(1);
  expect(reads).toBe(0);
  expect(firstRowFrameRulePt(rows, 3)).toBeUndefined();
});
