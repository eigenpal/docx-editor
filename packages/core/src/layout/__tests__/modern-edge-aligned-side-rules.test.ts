import { expect, test } from 'bun:test';
import { readOoxmlPart, serializeOoxmlPart, type OoxmlElement } from '@docx-editor.dev/core/store';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '../semantic-layout.ts';
import { withSharedGridLineSideRules } from '../legacy-table-side-rules.ts';
import { readTableStructure } from '../semantic-table.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';

// Compatibility mode 15 puts the OUTER edge of a left- or right-aligned table's side rule on
// the aligned edge. Captured `dxa` controls (0.5 to 6pt single and 3pt thick rules, 0 to
// 10.8pt margins, indents, fixed and autofit layout) centre every vertical rule on a grid
// line that sits half a rule inward, and measure each margin from the rule centre.
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
interface Shape {
  readonly jc?: string;
  readonly cols?: readonly number[];
  readonly sz?: number;
  readonly outerSz?: number;
  readonly style?: string;
  readonly margin?: number;
  readonly fixed?: boolean;
  readonly extra?: string;
  readonly text?: string;
  readonly rows?: string;
  readonly widthType?: string;
}
function source(shape: Shape = {}) {
  const { cols = [2880], sz = 24, style = 'single', margin = 5.4, fixed = true } = shape;
  const outer = shape.outerSz ?? sz;
  const rule = (side: string, size: number) => `<w:${side} w:val="${style}" w:sz="${size}"/>`;
  const borders = `<w:tblBorders>${rule('top', sz)}${rule('left', outer)}${rule('bottom', sz)}${rule('right', outer)}${rule('insideH', sz)}${rule('insideV', sz)}</w:tblBorders>`;
  const width = cols.reduce((sum, col) => sum + col, 0);
  const cells = cols
    .map(
      (col, index) =>
        `<w:tc><w:tcPr><w:tcW w:w="${col}" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>${shape.text ?? `C${index}`}</w:t></w:r></w:p></w:tc>`
    )
    .join('');
  const xml =
    `<w:tbl><w:tblPr><w:tblW w:w="${width}" w:type="${shape.widthType ?? 'dxa'}"/>` +
    `${fixed ? '<w:tblLayout w:type="fixed"/>' : ''}${shape.jc ? `<w:jc w:val="${shape.jc}"/>` : ''}` +
    `${shape.extra ?? ''}${borders}<w:tblCellMar><w:left w:type="dxa" w:w="${margin * 20}"/>` +
    `<w:right w:type="dxa" w:w="${margin * 20}"/></w:tblCellMar></w:tblPr><w:tblGrid>` +
    `${cols.map((col) => `<w:gridCol w:w="${col}"/>`).join('')}</w:tblGrid>` +
    `${shape.rows ?? `<w:tr>${cells}</w:tr>`}</w:tbl>`;
  const parsed = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${xml}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!parsed.ok) throw new Error(parsed.reason);
  const body = parsed.part.root.children.find((node) => node.kind === 'body')! as OoxmlElement;
  return { part: parsed.part, table: body.children[0]! as OoxmlElement };
}
function read(table: OoxmlElement, mode?: number, width = 300, depth = 0) {
  return readTableStructure(table, width, depth, undefined, 'proposed', undefined, mode)!;
}
function layout(
  part: ReturnType<typeof source>['part'],
  mode?: number,
  session = createLayoutSession(),
  width = 300
) {
  return layoutSemanticDocument(part, 0, {
    compatibilityMode: mode,
    measurer: createFixedMeasurer(6, 12),
    session,
    geometry: { width, height: 792, margin: { top: 0, right: 0, bottom: 0, left: 0 } },
  });
}
function firstTable(result: ReturnType<typeof layout>) {
  const fragment = result.pages[0]!.fragments[0]!;
  if (fragment.kind !== 'table') throw new Error('Expected table');
  return fragment;
}
function contentEdges(result: ReturnType<typeof layout>, cellIndex = 0) {
  const fragment = firstTable(result);
  const cell = fragment.rows[0]!.cells[cellIndex]!;
  const paragraph = cell.blocks[0]!;
  if (paragraph.kind !== 'paragraph') throw new Error('Expected paragraph');
  const line = paragraph.lines[0]!.box;
  const left = line.x - cell.box.x;
  return { cell, left, right: cell.box.width - left - line.width, lines: paragraph.lines.length };
}

for (const margin of [0, 5.4]) {
  for (const sz of [4, 24]) {
    const half = sz / 16;
    test(`mode 15 left dxa table moves its grid by half a ${sz / 8}pt rule at margin ${margin}`, () => {
      const { part, table } = source({ margin, sz });
      const before = serializeOoxmlPart(part);
      const structure = read(table, 15);
      expect(structure.outerRuleOffsetPt).toBe(half);
      expect(structure.rows[0]!.cells[0]!.centeredSideRules).toBe(true);
      expect(structure.rows[0]!.cells[0]!.centeredSidePaint).toBe(true);
      const result = layout(part, 15);
      expect(firstTable(result).box.x).toBe(half);
      const { cell, left, right } = contentEdges(result);
      expect(left).toBeCloseTo(Math.max(margin, half), 8);
      expect(right).toBeCloseTo(Math.max(margin, half), 8);
      const strokes = cell.borders!.strokes!;
      // The outer edge of the leading rule sits on the text column edge.
      expect(cell.box.x + strokes.find((edge) => edge.side === 'left')!.x).toBeCloseTo(0, 8);
      expect(strokes.find((edge) => edge.side === 'right')!.x).toBeCloseTo(144 - half, 8);
      expect(serializeOoxmlPart(part)).toBe(before);
    });
  }
}

test('mode 15 left table keeps its indent to the outer rule edge', () => {
  const { part } = source({ extra: '<w:tblInd w:w="360" w:type="dxa"/>' });
  expect(firstTable(layout(part, 15)).box.x).toBe(19.5);
  expect(contentEdges(layout(part, 15)).left).toBeCloseTo(5.4, 8);
});

test('thick rules, autofit layout, and an overflowing fixed left table take the same geometry', () => {
  for (const shape of [
    { style: 'thick' },
    { fixed: false },
    { jc: 'right', fixed: false },
    { cols: [6000] },
    { extra: '<w:tblInd w:w="3200" w:type="dxa"/>' },
  ] satisfies Shape[]) {
    const structure = read(source(shape).table, 15);
    expect(Math.abs(structure.outerRuleOffsetPt!)).toBe(1.5);
    expect(structure.rows[0]!.cells[0]!.centeredSideRules).toBe(true);
  }
  // A full-width fixed table keeps its outer rule edge on the margin and overflows the other.
  const full = layout(source({ cols: [6000] }).part, 15);
  expect(firstTable(full).box.x).toBe(1.5);
  expect(contentEdges(full).right).toBeCloseTo(5.4, 8);
});

test('mode 15 right dxa table moves its grid inward by half the trailing rule', () => {
  const { part, table } = source({ jc: 'right', cols: [1440, 1440] });
  expect(read(table, 15).outerRuleOffsetPt).toBe(-1.5);
  const result = layout(part, 15);
  const fragment = firstTable(result);
  expect(fragment.box.x).toBe(300 - 144 - 1.5);
  const last = fragment.rows[0]!.cells[1]!;
  const stroke = last.borders!.strokes!.find((edge) => edge.side === 'right')!;
  expect(last.box.x + stroke.x + stroke.width).toBeCloseTo(300, 8);
  for (const index of [0, 1]) {
    const edges = contentEdges(result, index);
    expect(edges.left).toBeCloseTo(5.4, 8);
    expect(edges.right).toBeCloseTo(5.4, 8);
  }
});

test('the reclaimed rule width changes where a mode 15 or newer left table wraps', () => {
  // 24 characters of 10pt text (130.9pt) fit the 133.2pt budget, not the 130.2pt
  // full-stroke budget. Mode 16 lays out as mode 15.
  const { part } = source({ text: 'aaaaaaaaaaa aaaaaaaaaaaa' });
  expect(contentEdges(layout(part, 15)).lines).toBe(1);
  expect(contentEdges(layout(part, 16)).lines).toBe(1);
  expect(layout(part, 16).pages).toEqual(layout(part, 15).pages);
});

// Captured fixed-layout controls drawn with `w:tblW w:type="auto"` put text and strokes where
// the matching `dxa` controls do, left and right aligned.
test('mode 15 auto-width left and right tables take the edge-aligned geometry', () => {
  for (const jc of [undefined, 'right']) {
    const auto = source({ jc, cols: [1440, 1440], sz: 4, widthType: 'auto' });
    const dxa = source({ jc, cols: [1440, 1440], sz: 4 });
    const structure = read(auto.table, 15);
    expect(structure.outerRuleOffsetPt).toBe(jc ? -0.25 : 0.25);
    expect(structure.rows[0]!.cells[1]!.centeredSideRules).toBe(true);
    const result = layout(auto.part, 15);
    expect(firstTable(result).box).toEqual(firstTable(layout(dxa.part, 15)).box);
    for (const index of [0, 1]) {
      const edges = contentEdges(result, index);
      expect(edges.left).toBeCloseTo(5.4, 8);
      expect(edges.right).toBeCloseTo(5.4, 8);
    }
  }
});

test('the reclaimed rule width changes where a mode 15 auto-width table wraps', () => {
  // The same 130.9pt line as the `dxa` case fits the 133.2pt budget, not the 130.2pt one.
  const shape = { text: 'aaaaaaaaaaa aaaaaaaaaaaa', widthType: 'auto' };
  expect(contentEdges(layout(source(shape).part, 15)).lines).toBe(1);
  expect(contentEdges(layout(source(shape).part, 16)).lines).toBe(1);
});

test('a vertical merge continuation does not block the shared grid line', () => {
  const merged = (vMerge: string, text: string) =>
    `<w:tc><w:tcPr><w:tcW w:w="1440" w:type="dxa"/>${vMerge}</w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  const rows =
    `<w:tr>${merged('<w:vMerge w:val="restart"/>', 'A')}${merged('', 'B')}</w:tr>` +
    `<w:tr>${merged('<w:vMerge/>', '')}${merged('', 'C')}</w:tr>`;
  const { table } = source({ cols: [1440, 1440], rows });
  expect(read(table, 15).outerRuleOffsetPt).toBe(1.5);
});

test('mode 15 keeps the full-stroke inset and unshifted grid for spaced tables', () => {
  const structure = read(source({ extra: '<w:tblCellSpacing w:w="20" w:type="dxa"/>' }).table, 15);
  expect(structure.outerRuleOffsetPt).toBeUndefined();
  expect(structure.rows[0]!.cells[0]!.centeredSideRules).toBeUndefined();
  expect(read(source().table, 15, 300, 1).outerRuleOffsetPt).toBe(1.5);
});

test('mode 15 positions the outer edges of uniform floating table borders', () => {
  for (const fixed of [false, true]) {
    for (const [spec, x] of [
      ['left', 1.5],
      ['center', 78],
      ['right', 154.5],
    ] as const) {
      const extra = `<w:tblpPr w:horzAnchor="margin" w:vertAnchor="text" w:tblpXSpec="${spec}" w:tblpY="1"/>`;
      const { table, part } = source({ extra, fixed, text: 'a ' + 'x'.repeat(20) });
      expect(read(table, 15).rows[0]!.cells[0]!.centeredSideRules).toBe(true);
      const page = layout(part, 15).pages[0]!;
      const placed = page.fragments.find((f) => f.kind === 'table');
      expect(placed?.box.x).toBeCloseTo(x, 3);
      const block = placed?.rows[0]?.cells[0]?.blocks[0];
      if (block?.kind !== 'paragraph') throw Error('Missing cell paragraph');
      expect(block.lines).toHaveLength(1);
    }
  }
});

test.each([false, true])(
  'floating tables keep the outside borders on the grid across missing dividers (fixed=%s)',
  (fixed) => {
    const extra =
      '<w:tblpPr w:horzAnchor="margin" w:vertAnchor="text" w:tblpXSpec="left" w:tblpY="1"/>';
    const cell = (edges = '', merge = '') =>
      `<w:tc><w:tcPr><w:tcW w:w="1440" w:type="dxa"/>${merge}<w:tcBorders>${edges}</w:tcBorders></w:tcPr><w:p><w:r><w:t>Label</w:t></w:r></w:p></w:tc>`;
    const hideLeft = '<w:left w:val="nil"/>';
    const hideRight = '<w:right w:val="nil"/>';
    const first = `<w:tr>${cell(hideRight)}${cell(hideLeft)}</w:tr>`;
    const rows = first + `<w:tr>${cell()}${cell()}</w:tr>`;
    const shape = { extra, fixed, cols: [1440, 1440], sz: 4, rows };
    const { table, part } = source(shape);
    const grid = read(table, 15);
    expect(grid.outerRuleOffsetPt).toBe(0.25);
    expect(grid.rows[1]!.cells[0]!.centeredSideRules).toBe(true);
    const placed = layout(part, 15).pages[0]!.fragments.find((f) => f.kind === 'table')!;
    expect(placed.box.x).toBeCloseTo(0.25, 6);
    expect(placed.rows[0]!.cells[1]!.box.x).toBeCloseTo(placed.rows[1]!.cells[1]!.box.x, 6);
    const merged =
      first +
      `<w:tr>${cell('', '<w:vMerge w:val="restart"/>')}${cell()}</w:tr>` +
      `<w:tr>${cell(hideLeft, '<w:vMerge/>')}${cell()}</w:tr>`;
    expect(read(source({ ...shape, rows: merged }).table, 15).outerRuleOffsetPt).toBe(0.25);
    for (const widthType of ['pct', 'auto']) {
      expect(read(source({ ...shape, widthType }).table, 15).outerRuleOffsetPt).toBeUndefined();
    }
    // A fixed frame keeps its opening side widths even where the next row
    // skips a column or hides a side. AutoFit needs continuous equal rules.
    for (const override of [
      { outerSz: 8 },
      { rows: first + `<w:tr>${cell(hideLeft)}${cell()}</w:tr>` },
      { rows: first + `<w:tr>${cell()}${cell(hideRight)}</w:tr>` },
      { rows: first + `<w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr>${cell()}</w:tr>` },
    ]) {
      const { table, part } = source({ ...shape, ...override });
      const half = 'outerSz' in override ? 0.5 : 0.25;
      expect(read(table, 15).outerRuleOffsetPt).toBe(fixed ? half : undefined);
      if (fixed) {
        const frame = layout(part, 15).pages[0]!.fragments.find((f) => f.kind === 'table')!;
        expect(frame.box.x).toBeCloseTo(half, 6);
      }
    }
  }
);

test('automatic floating tables align equal side borders with the grid', () => {
  const aligned = '<w:tblpPr w:horzAnchor="margin" w:tblpXSpec="right" w:vertAnchor="text"/>';
  const offset = '<w:tblpPr w:horzAnchor="margin" w:tblpX="21" w:vertAnchor="text"/>';
  for (const fixed of [false, true]) {
    const shape = { fixed, widthType: 'auto', sz: 4 };
    const { part, table } = source({ ...shape, extra: aligned });
    const before = serializeOoxmlPart(part);
    const placed = firstTable(layout(part, 15));
    expect(placed.box.x + placed.box.width).toBeCloseTo(300 - 0.25, 5);
    expect(contentEdges(layout(part, 15)).left).toBeCloseTo(5.4, 5);
    expect(serializeOoxmlPart(part)).toBe(before);
    const pair = source({ ...shape, cols: [1440, 1440], extra: offset });
    expect(read(pair.table, 15).outerRuleOffsetPt).toBe(0.25);
    expect(read(pair.table, 15).rows[0]!.cells[1]!.centeredSideRules).toBe(true);
    expect(read(table, 14).outerRuleOffsetPt).toBeUndefined();
    const single = source({ ...shape, extra: offset });
    expect(read(single.table, 15).outerRuleOffsetPt).toBeUndefined();
    const thin = source({ ...shape, extra: aligned, sz: 2 });
    expect(read(thin.table, 15).outerRuleOffsetPt).toBeUndefined();
  }
});

test('floating percentage tables measure their grid and position from the same border', () => {
  for (const fixed of [false, true]) {
    for (const [spec, x] of [
      ['left', 1.5],
      ['center', 75.75],
      ['right', 150],
    ] as const) {
      const extra = `<w:tblpPr w:horzAnchor="margin" w:vertAnchor="text" w:tblpXSpec="${spec}" w:tblpY="1"/>`;
      const { part, table } = source({ extra, fixed, widthType: 'pct', cols: [1250, 1250] });
      const structure = read(table, 15);
      expect(structure.outerRuleOffsetPt).toBe(1.5);
      // The grid uses half of 300 - 3 pt. The outer edges add 1.5 pt per side.
      const result = layout(part, 15);
      const placed = result.pages[0]!.fragments.find((f) => f.kind === 'table');
      expect(placed?.box.width).toBeCloseTo(148.5, 5);
      expect(placed?.box.x).toBeCloseTo(x, 5);
      const first = placed!.rows[0]!.cells[0]!;
      const text = first.blocks[0]!;
      if (text.kind !== 'paragraph') throw Error('Missing cell text');
      expect(text.lines[0]!.box.x - first.box.x).toBeCloseTo(5.4, 5);
    }
  }
});

test('floating percentages retain the old grid for earlier modes, separate cells, and reversed tables', () => {
  const anchor = '<w:tblpPr w:horzAnchor="margin" w:tblpXSpec="center" w:tblpY="1"/>';
  const table = (more = '') =>
    source({ extra: anchor + more, widthType: 'pct', cols: [2500, 2500] }).table;
  for (const structure of [
    read(table(), 14),
    read(table('<w:tblCellSpacing w:w="20" w:type="dxa"/>'), 15),
    read(table('<w:bidiVisual/>'), 15),
  ])
    expect(structure.rows[0]!.cells[0]!.centeredSideRules).toBeUndefined();
});

function insetFirstRow(border: 'nil' | 'single', fixed: boolean) {
  const first =
    '<w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr><w:tc><w:tcPr>' +
    '<w:tcW w:w="1440" w:type="dxa"/><w:tcBorders>' +
    `<w:left w:val="${border}" w:sz="4"/><w:right w:val="nil"/></w:tcBorders>` +
    '</w:tcPr><w:p><w:r><w:t>Title</w:t></w:r></w:p></w:tc></w:tr>';
  const second =
    '<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:tcW w:w="1800" w:type="dxa"/></w:tcPr>' +
    '<w:p><w:r><w:t>Details</w:t></w:r></w:p></w:tc></w:tr>';
  return source({
    rows: first + second,
    cols: [360, 1440],
    sz: 4,
    outerSz: 12,
    fixed,
    widthType: fixed ? 'auto' : 'dxa',
    extra: '<w:tblInd w:w="-60" w:type="dxa"/>',
  });
}

test('a borderless first row after a gap keeps the mode 15 grid at its indent', () => {
  for (const fixed of [true, false]) {
    const { part, table } = insetFirstRow('nil', fixed);
    const before = serializeOoxmlPart(part);
    expect(read(table, 15).outerRuleOffsetPt).toBeUndefined();
    const fragment = firstTable(layout(part, 15));
    expect(fragment.box.x).toBeCloseTo(-3);
    expect(fragment.rows[1]!.cells[0]!.box.x).toBeCloseTo(-3);
    expect(fragment.rows[0]!.cells[0]!.box.x).toBeCloseTo(15);
    expect(serializeOoxmlPart(part)).toBe(before);
  }
});

test('a narrow first border after a gap sets the offset for both rows in mode 15', () => {
  for (const fixed of [true, false]) {
    const { part, table } = insetFirstRow('single', fixed);
    // The title has a 0.5pt border. The 1.5pt border below it does not move the grid.
    expect(read(table, 15).outerRuleOffsetPt).toBe(0.25);
    const result = layout(part, 15);
    const fragment = firstTable(result);
    expect(fragment.box.x).toBeCloseTo(-2.75);
    expect(fragment.rows[0]!.cells[0]!.box.x).toBeCloseTo(15.25);
    expect(fragment.rows[1]!.cells[0]!.box.x).toBeCloseTo(-2.75);
    expect(contentEdges(result).left).toBeCloseTo(5.4);
  }
});

test('mode 15 rows that skip grid columns keep the one-width geometry', () => {
  // One rule width on every side: the grid moves in by half the rule and the rules centre on
  // their grid lines, also when a row starts after the first grid column (17.4.15).
  const gridBefore =
    '<w:tr><w:tc><w:tcPr><w:tcW w:w="1440" w:type="dxa"/></w:tcPr><w:p/></w:tc><w:tc><w:tcPr><w:tcW w:w="1440" w:type="dxa"/></w:tcPr><w:p/></w:tc></w:tr>' +
    '<w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr><w:tc><w:tcPr><w:tcW w:w="1440" w:type="dxa"/></w:tcPr><w:p/></w:tc></w:tr>';
  const structure = read(source({ cols: [1440, 1440], rows: gridBefore }).table, 15);
  expect(structure.outerRuleOffsetPt).toBe(1.5);
  expect(structure.rows[0]!.cells[0]!.centeredSideRules).toBe(true);
  expect(structure.rows[1]!.cells[0]!.centeredSideRules).toBe(true);
});

test('a wider first border after a gap sets the grid offset in mode 15', () => {
  const cell = (borders = '') =>
    `<w:tc><w:tcPr><w:tcW w:w="1440" w:type="dxa"/>${borders}</w:tcPr><w:p/></w:tc>`;
  const rows =
    `<w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr>${cell('<w:tcBorders><w:left w:val="single" w:sz="48"/></w:tcBorders>')}</w:tr>` +
    `<w:tr>${cell()}${cell()}</w:tr>`;
  const structure = read(source({ sz: 4, cols: [1440, 1440], rows, fixed: false }).table, 15);
  expect(structure.outerRuleOffsetPt).toBe(3);
  expect(structure.rows[1]!.cells[0]!.centeredSideRules).toBe(true);
});

test('a mode 15 mixed AutoFit table wider than its room keeps the inset only at auto width', () => {
  // A 1.5pt frame around 0.5pt inner rules on a 350pt grid in a 300pt container.
  const shape = { sz: 4, outerSz: 12, cols: [3500, 3500], fixed: false };
  const auto = read(source({ ...shape, widthType: 'auto' }).table, 15);
  expect(auto.outerRuleOffsetPt).toBeUndefined();
  expect(auto.rows[0]!.cells.some((cell) => cell.centeredSideRules)).toBe(false);
  // An absolute width centres the rules and moves the grid in by half the frame.
  const absolute = read(source(shape).table, 15);
  expect(absolute.outerRuleOffsetPt).toBe(0.75);
  expect(absolute.rows[0]!.cells[0]!.centeredSideRules).toBe(true);
  // The automatic-width table in its room takes the mixed geometry.
  const fits = read(source({ ...shape, cols: [2000, 2000], widthType: 'auto' }).table, 15);
  expect(fits.outerRuleOffsetPt).toBe(0.75);
});

test('a mode 15 auto-width AutoFit table wider than its room keeps the inset on either side', () => {
  const shape = { sz: 4, outerSz: 12, cols: [3500, 3500], fixed: false, widthType: 'auto' };
  const right = read(source({ ...shape, jc: 'right' }).table, 15);
  expect(right.outerRuleOffsetPt).toBeUndefined();
  expect(right.rows[0]!.cells.some((cell) => cell.centeredSideRules)).toBe(false);
  // An absolute width right-aligned moves its grid in by half the trailing frame.
  expect(
    read(source({ ...shape, jc: 'right', widthType: 'dxa' }).table, 15).outerRuleOffsetPt
  ).toBe(-0.75);
});

test.each(['left', 'center', 'right'])(
  'an AutoFit column can widen within a %s table without adding the shared border twice',
  (jc) => {
    const shape = { fixed: false, cols: [400, 2600], text: 'Name', jc };
    for (const sz of [4, 24]) {
      const { part } = source({ ...shape, sz });
      const result = layout(part, 15);
      const { cell, left, right, lines } = contentEdges(result);
      expect(lines).toBe(1);
      expect(left).toBeCloseTo(5.4);
      expect(right).toBeCloseTo(5.4);
      const paragraph = cell.blocks[0]!;
      if (paragraph.kind !== 'paragraph') throw Error('Expected the label');
      const label = paragraph.lines[0]!.spans[0]!;
      expect(label.text).toBe('Name');
      expect(cell.box.width).toBeCloseTo(label.box.width + left + right);
      expect(firstTable(result).box.width).toBeCloseTo(150);
    }
  }
);

test('a mode 15 mixed dxa table that only widens for its content keeps the inset', () => {
  // A 1.5pt frame around 3pt inner rules; a long word widens the 200pt grid past 300pt.
  const shape = { sz: 24, outerSz: 12, cols: [2000, 2000], fixed: false, text: 'W'.repeat(70) };
  const result = layout(source(shape).part, 15);
  expect(firstTable(result).box.x).toBe(0);
  // A stated width that already overflows keeps the centred geometry.
  expect(read(source({ ...shape, cols: [3500, 3500] }).table, 15).outerRuleOffsetPt).toBe(0.75);
});

test('a mode 15 mixed table keeps the inset when an outer rule is not simple', () => {
  const cell = (borders: string, text: string) =>
    `<w:tc><w:tcPr><w:tcW w:w="1440" w:type="dxa"/><w:tcBorders>${borders}</w:tcBorders></w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  const dashed = (side: string) => `<w:${side} w:val="dashed" w:sz="12"/>`;
  const thin = (side: string) => `<w:${side} w:val="single" w:sz="4"/>`;
  const thick = (side: string) => `<w:${side} w:val="single" w:sz="12"/>`;
  const rows = (first: string, second: string) =>
    `<w:tr>${cell(first, 'A')}${cell(second, 'B')}</w:tr>`;
  // A dashed leading rule on a left table: no centred cell.
  const lead = read(
    source({
      sz: 4,
      cols: [1440, 1440],
      rows: rows(dashed('left') + thin('right'), thin('left') + thin('right')),
    }).table,
    15
  );
  expect(lead.rows[0]!.cells.some((c) => c.centeredSideRules)).toBe(false);
  // A dashed trailing rule on a left table: no centred cell either.
  const trail = read(
    source({
      sz: 4,
      cols: [1440, 1440],
      rows: rows(thick('left') + thin('right'), thin('left') + dashed('right')),
    }).table,
    15
  );
  expect(trail.rows[0]!.cells.some((c) => c.centeredSideRules)).toBe(false);
  // A dashed inner rule on a right table with a simple trailing rule still centres.
  const inner = read(
    source({
      sz: 4,
      jc: 'right',
      cols: [1440, 1440],
      rows: rows(thin('left') + thin('right'), dashed('left') + thick('right')),
    }).table,
    15
  );
  expect(inner.outerRuleOffsetPt).toBe(-0.75);
});

// A `double` rule (ST_Border, ECMA-376 §17.18.2) of `w:sz` 6 paints a band of 2.25pt, the
// width of a single rule of `w:sz` 18.
test('mode 15 double rules take the geometry of single rules as wide as their band', () => {
  const compound = read(source({ style: 'double', sz: 6 }).table, 15);
  const twin = read(source({ sz: 18 }).table, 15);
  expect(compound.outerRuleOffsetPt).toBe(1.125);
  expect(compound.outerRuleOffsetPt).toBe(twin.outerRuleOffsetPt);
  expect(compound.rows[0]!.cells[0]!.centeredSideRules).toBe(true);
  expect(compound.columnWidthsPt).toEqual(twin.columnWidthsPt);
});

test('mode 15 keeps the edge-aligned grid for an absolute-width table wider than its room', () => {
  // AutoFit and fixed tables with a `dxa` width put the outer rule edge on the aligned edge
  // even when the outer box overflows, left- or right-aligned.
  const autofit = source({ fixed: false }).table;
  expect(read(autofit, 15, 147).outerRuleOffsetPt).toBe(1.5);
  expect(read(autofit, 15, 146.9).outerRuleOffsetPt).toBe(1.5);
  expect(read(source({ fixed: false, cols: [5960] }).table, 15).outerRuleOffsetPt).toBe(1.5);
  const right = source({ jc: 'right', cols: [6000] });
  expect(read(right.table, 15).outerRuleOffsetPt).toBe(-1.5);
  expect(read(right.table, 15).rows[0]!.cells[0]!.centeredSideRules).toBe(true);
  expect(firstTable(layout(right.part, 15)).box.x).toBe(-1.5);
  // A right-to-left AutoFit table shares its rules too: leading-aligned, its grid moves one
  // outer rule toward its visual left; trailing-aligned, it stays on the aligned edge.
  const bidi = read(source({ extra: '<w:bidiVisual/>', fixed: false }).table, 15);
  expect(bidi.outerRuleOffsetPt).toBe(-3);
  expect(bidi.rows[0]!.cells[0]!.centeredSideRules).toBe(true);
  const trailing = read(source({ extra: '<w:bidiVisual/>', fixed: false, jc: 'right' }).table, 15);
  expect(trailing.outerRuleOffsetPt).toBe(0);
});

test('a widened right-to-left AutoFit table keeps its rule offset', () => {
  // A word wider than the stated width widens the grid; the aligned side stays put.
  for (const [jc, rightEdge] of [
    [undefined, 297],
    ['right', undefined],
  ] as const) {
    const narrow = source({ extra: '<w:bidiVisual/>', fixed: false, cols: [1000], jc });
    const wide = source({
      extra: '<w:bidiVisual/>',
      fixed: false,
      cols: [1000],
      jc,
      text: 'W'.repeat(20),
    });
    const before = firstTable(layout(narrow.part, 15));
    const after = firstTable(layout(wide.part, 15));
    expect(after.box.width).toBeGreaterThan(before.box.width);
    if (rightEdge === undefined) expect(after.box.x).toBe(before.box.x);
    else {
      expect(before.box.x + before.box.width).toBeCloseTo(rightEdge, 8);
      expect(after.box.x + after.box.width).toBeCloseTo(rightEdge, 8);
    }
  }
});

test('legacy modes align the content edge, newer modes take the edge-aligned grid', () => {
  // A left table with a stated indent in an absent, 11, 12 or 14 mode puts its first content
  // edge on the text column; mode 15 and every newer mode move the grid by half the outer rule.
  const indented = { extra: '<w:tblInd w:w="0" w:type="dxa"/>' };
  for (const mode of [undefined, 11, 12, 14]) {
    const { part, table } = source(indented);
    expect(read(table, mode).outerRuleOffsetPt).toBe(-5.4);
    expect(firstTable(layout(part, mode)).box.x).toBe(-5.4);
    // Without a stated indent or a table style, the outer edge stays on the text column.
    expect(read(source().table, mode).outerRuleOffsetPt).toBeUndefined();
    // A default table style applies even when it states no table properties.
    const bare = buildStyleCascadeTable(
      readOoxmlPart(
        `<w:styles xmlns:w="${W}"><w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/></w:style></w:styles>`,
        { name: '/word/styles.xml', contentType: 'app/xml' }
      ).part!.root
    );
    expect(
      readTableStructure(source().table, 300, 0, bare, 'proposed', undefined, mode)!
        .outerRuleOffsetPt
    ).toBe(-5.4);
  }
  for (const mode of [15, 16, 17]) {
    const { part, table } = source();
    expect(read(table, mode).outerRuleOffsetPt).toBe(1.5);
    expect(firstTable(layout(part, mode)).box.x).toBe(1.5);
  }
  expect(read(source({ jc: 'center' }).table, 15).outerRuleOffsetPt).toBeUndefined();
  expect(firstTable(layout(source({ jc: 'center' }).part, 15)).box.x).toBe(78);
});

test('a retained session relays an edge-aligned table when the mode or width changes', () => {
  const { part, table } = source({ fixed: false });
  const session = createLayoutSession();
  for (const mode of [14, 15, 12, 15, 14])
    expect(layout(part, mode, session).pages).toEqual(layout(part, mode).pages);
  for (const width of [300, 146.9, 147, 300])
    expect(layout(part, 15, session, width).pages).toEqual(
      layout(part, 15, createLayoutSession(), width).pages
    );
  expect(firstTable(layout(part, 15, session, 146.9)).box.x).toBe(1.5);
  expect(read(table, 16).outerRuleOffsetPt).toBe(1.5);
  expect(read(table, 15).outerRuleOffsetPt).toBe(1.5);
});

test('mode 15 centres a wider outer frame and moves the grid by half of it', () => {
  // A 6pt frame around 3pt inside rules: the grid moves in by 3pt and every rule, wide or
  // narrow, is centred on its grid line.
  const structure = read(source({ cols: [1440, 1440], outerSz: 48 }).table, 15);
  expect(structure.outerRuleOffsetPt).toBe(3);
  expect(structure.rows[0]!.cells[0]!.centeredSideRules).toBe(true);
  expect(structure.rows[0]!.cells[1]!.centeredSideRules).toBe(true);
});

test('side-rule reuse respects changed borders and grid coverage', () => {
  const structure = read(source({ cols: [1440, 1440] }).table, 15);
  const shape = {
    ...structure,
    compatibilityMode: 15,
    depth: 0,
    floating: false,
    widthType: structure.tableWidth.type,
    containerWidthPt: 300,
  };
  const initial = withSharedGridLineSideRules(structure.rows, shape);
  expect(initial.outerRuleOffsetPt).toBe(1.5);
  const row = structure.rows[0]!;
  const cell = row.cells[0]!;
  const borders = cell.contentBorders ?? cell.borders;
  if (borders.left.state !== 'edge') throw Error('Missing left border');
  const changedRows = [
    {
      ...row,
      cells: [
        {
          ...cell,
          contentBorders: {
            ...borders,
            left: { ...borders.left, state: 'edge' as const, widthPt: 1 },
          },
        },
        ...row.cells.slice(1),
      ],
    },
  ];
  // A narrower leading rule makes the grid mixed: it moves by half that leading rule.
  expect(withSharedGridLineSideRules(changedRows, shape).outerRuleOffsetPt).toBe(0.5);
  // A grid column that no cell covers keeps the one-width geometry.
  expect(
    withSharedGridLineSideRules(structure.rows, {
      ...shape,
      columnWidthsPt: [...shape.columnWidthsPt, 10],
    }).outerRuleOffsetPt
  ).toBe(1.5);
  expect(withSharedGridLineSideRules(structure.rows, shape).outerRuleOffsetPt).toBe(1.5);
});

test.each([false, true])(
  'a first leading rule aligns the grid when a later row omits its rule (fixed=%s)',
  (fixed) => {
    const cell = (props = '') =>
      `<w:tc><w:tcPr>${props}</w:tcPr><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc>`;
    const full = `<w:tr>${cell()}${cell()}</w:tr>`;
    const partial = `<w:tr>${cell('<w:tcBorders><w:left w:val="nil"/></w:tcBorders>')}${cell()}</w:tr>`;
    const shape = { cols: [1800, 1800], sz: 8, fixed };
    const { part, table } = source({ ...shape, rows: full + partial });
    expect(read(table, 15).outerRuleOffsetPt).toBe(0.5);
    const fragment = firstTable(layout(part, 15));
    for (const row of fragment.rows) {
      const first = row.cells[0]!;
      expect(first.box.x).toBe(0.5);
      expect(first.blocks[0]!.box.x).toBeCloseTo(5.9, 6);
    }
    // A missing first rule leaves the grid on the text edge.
    const reversed = source({ ...shape, rows: partial + full });
    expect(read(reversed.table, 15).outerRuleOffsetPt).toBeUndefined();
    const centered = source({ ...shape, jc: 'center', rows: full + partial });
    expect(read(centered.table, 15).outerRuleOffsetPt).toBeUndefined();
  }
);

test('a fitted automatic grid leaves half the visible leading rule outside the grid', () => {
  const cell = (side: 'left' | 'right') =>
    '<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="3000"/>' +
    `<w:tcBorders><w:${side} w:val="nil"/></w:tcBorders></w:tcPr><w:p/></w:tc>`;
  const { part } = source({
    cols: [3000, 2995],
    sz: 4,
    fixed: false,
    widthType: 'auto',
    rows: `<w:tr>${cell('right')}${cell('right')}</w:tr><w:tr>${cell('left')}${cell('left')}</w:tr>`,
  });
  const table = firstTable(layout(part, 15));
  expect(table.box.x).toBe(0.25);
  expect(table.box.width).toBe(299.75);
  for (const row of table.rows) expect(row.cells[1]!.box.x).toBe(150.25);
  const session = createLayoutSession();
  for (const width of [300, 280, 300]) {
    expect(layout(part, 15, session, width).pages).toEqual(
      layout(part, 15, createLayoutSession(), width).pages
    );
  }
});

test.each([false, true])(
  'a partial header frame keeps body margins on the shared grid (fixed=%s)',
  (fixed) => {
    const cell = (text: string, properties = '') =>
      `<w:tc><w:tcPr>${properties}</w:tcPr><w:p><w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t>${text}</w:t></w:r></w:p></w:tc>`;
    const header = `<w:tr>${cell('', '<w:tcBorders><w:left w:val="nil"/><w:top w:val="nil"/></w:tcBorders>')}${cell('Header', '<w:gridSpan w:val="2"/>')}</w:tr>`;
    const body = `<w:tr>${cell('12.34')}${cell('12.34', '<w:tcBorders><w:left w:val="nil"/></w:tcBorders>')}${cell('12.34')}</w:tr>`;
    const { part, table } = source({ cols: [820, 820, 820], sz: 4, fixed, rows: header + body });
    const structure = read(table, 15);
    expect(structure.outerRuleOffsetPt).toBeUndefined();
    for (const cell of structure.rows[1]!.cells) expect(cell.centeredSideRules).toBe(true);
    const fragment = firstTable(layout(part, 15));
    for (const cell of fragment.rows[1]!.cells) {
      const paragraph = cell.blocks[0]!;
      if (paragraph.kind !== 'paragraph') throw Error('Expected paragraph');
      expect(paragraph.lines).toHaveLength(1);
      expect(paragraph.lines[0]!.box.x - cell.box.x).toBeCloseTo(5.4, 6);
    }
    expect(fragment.rows[1]!.cells[0]!.borders?.right?.widthPt).toBe(0.5);
    const session = createLayoutSession();
    for (const width of [300, 120, 300]) {
      expect(layout(part, 15, session, width).pages).toEqual(
        layout(part, 15, createLayoutSession(), width).pages
      );
    }
    const mixed = source({
      cols: [820, 820, 820],
      sz: 4,
      rows: header.replace('w:val="nil"', 'w:val="double" w:sz="8"') + body,
    });
    // A double header rule is a single rule as wide as its band: the body rules still centre,
    // and the grid moves in by half the first row's 3pt leading band.
    const withDouble = read(mixed.table, 15);
    expect(withDouble.rows[1]!.cells[0]!.centeredSideRules).toBe(true);
    expect(withDouble.outerRuleOffsetPt).toBe(1.5);
  }
);

for (const style of ['dotted', 'dotDash']) {
  test(`a ${style} side rule leaves room for the last character and keeps its stroke pattern`, () => {
    const { part } = source({ cols: [1460], sz: 8, style, margin: 0, text: 'ABCDEF GHIJK' });
    const layout15 = layout(part, 15);
    const { left, right, lines, cell } = contentEdges(layout15);
    expect({ left, right, lines }).toEqual({ left: 0.5, right: 0.5, lines: 1 });
    expect(cell.box.x).toBe(0.5);
    const stroke = cell.borders!.strokes!.find((s) => s.side === 'left')!;
    expect(stroke.cssStyle).toBe(style === 'dotted' ? 'dotted' : 'dashed');
    expect(stroke.x + cell.box.x).toBe(0);
  });
}

test.each(['ins', 'del'])('revision views keep the same fitted column for a tracked %s', (kind) => {
  const text = kind === 'ins' ? '<w:t>Name</w:t>' : '<w:delText>Name</w:delText>';
  const change = `<w:${kind} w:id="1" w:author="A"><w:r>${text}</w:r></w:${kind}>`;
  const content = (width: number, runs: string) =>
    `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr><w:p>${runs}</w:p></w:tc>`;
  const rows = `<w:tr>${content(400, change)}${content(2600, '<w:r><w:t>Value</w:t></w:r>')}</w:tr>`;
  const { part } = source({ fixed: false, cols: [400, 2600], rows });
  const widths = (['all-markup', 'original', 'proposed'] as const).map((displayMode) => {
    const result = layoutSemanticDocument(part, 0, {
      compatibilityMode: 15,
      measurer: createFixedMeasurer(6, 12),
      displayMode,
      geometry: { width: 300, height: 792, margin: { top: 0, right: 0, bottom: 0, left: 0 } },
    });
    const table = firstTable(result);
    expect(table.box.width).toBeCloseTo(150);
    return table.rows[0]!.cells[0]!.box.width;
  });
  expect(widths[0]!).toBeGreaterThan(20);
  for (const width of widths.slice(1)) expect(width).toBeCloseTo(widths[0]!);
});
