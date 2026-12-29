// The page offset of a floating table with cell spacing in compatibility mode 14.
//
// w:tblpPr (CT_TblPPr, ECMA-376 Part 1 §17.4.57) gives a w:tblpX offset from the page or margin
// (ST_HAnchor, §17.18.35). Captured mode-14 tables with w:tblCellSpacing (CT_TblWidth, §17.4.43
// in a row, §17.4.45 in a table) start the text of their first cell there. The frame, the gap,
// the cell rule, and the cell margin sit before it. The standard does not define this inset.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '../semantic-layout.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WIDTH = 8475;
const PAGE = 595.3;
const MARGIN = 90;
/** `w:tblpX="1948"`: numeric horizontal offsets have a one-twip origin. */
const OFFSET = 97.35;

interface Shape {
  readonly position?: string;
  /** `w:tblCellSpacing` in twips, or `null` for none. */
  readonly spacing?: number | null;
  /** State the spacing on the table only, not on each row. */
  readonly tableOnly?: boolean;
  readonly margin?: number;
  /** Rules in eighths of a point. */
  readonly size?: number;
  readonly columns?: number;
  readonly width?: string;
  readonly fixed?: boolean;
  readonly extra?: string;
  readonly overlap?: string;
  readonly rowExtra?: string;
  /** Leave the first grid column of the first row empty (w:gridBefore, §17.4.15). */
  readonly skipFirst?: boolean;
  readonly rows?: number;
}

function part(shape: Shape) {
  const { spacing = 7, margin = 90, size = 4, columns = 3 } = shape;
  const column = WIDTH / columns;
  const gap = spacing === null ? '' : `<w:tblCellSpacing w:w="${spacing}" w:type="dxa"/>`;
  const rules = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map((side) => `<w:${side} w:val="${size ? 'single' : 'nil'}" w:sz="${size}" w:space="0"/>`)
    .join('');
  const cells = Array.from({ length: columns }, (_, index) => {
    const edge = index === 0 || index === columns - 1 ? 1 : 0;
    const width = Math.round(column - (spacing ?? 0) * (2 + edge));
    return (
      `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>` +
      `<w:p><w:r><w:t>C${index}</w:t></w:r></w:p></w:tc>`
    );
  });
  const row = (skip = false) =>
    `<w:tr>${shape.rowExtra ?? ''}<w:trPr>${skip ? '<w:gridBefore w:val="1"/>' : ''}` +
    `${shape.tableOnly ? '' : gap}</w:trPr>${cells.slice(skip ? 1 : 0).join('')}</w:tr>`;
  const position = shape.position ?? 'w:horzAnchor="page" w:tblpX="1948"';
  const table =
    `<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="text" ${position} w:tblpY="1"/>${shape.overlap ?? ''}` +
    `${shape.width ?? '<w:tblW w:w="0" w:type="auto"/>'}${shape.extra ?? ''}${gap}` +
    `<w:tblBorders>${rules}</w:tblBorders>` +
    (shape.fixed === false ? '' : '<w:tblLayout w:type="fixed"/>') +
    `<w:tblCellMar><w:left w:w="${margin}" w:type="dxa"/><w:right w:w="${margin}" w:type="dxa"/>` +
    `</w:tblCellMar></w:tblPr><w:tblGrid>${`<w:gridCol w:w="${column}"/>`.repeat(columns)}</w:tblGrid>` +
    `${row(shape.skipFirst)}${row().repeat((shape.rows ?? 2) - 1)}</w:tbl>`;
  const parsed = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${table}<w:p><w:r><w:t>After</w:t></w:r></w:p></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.part;
}

const optionsFor = (mode: number | undefined, height = 842) => ({
  measurer: createFixedMeasurer(6, 12),
  session: createLayoutSession(),
  geometry: {
    width: PAGE,
    height,
    margin: { top: 72, right: MARGIN, bottom: 72, left: MARGIN },
  },
  ...(mode === undefined ? {} : { compatibilityMode: mode }),
});

/** Each fragment of the table, with page x positions. */
function place(shape: Shape, mode: number | undefined, height?: number) {
  return layoutSemanticDocument(part(shape), 0, optionsFor(mode, height))
    .pages.flatMap((page) => page.fragments)
    .flatMap((fragment) => (fragment.kind === 'table' ? [fragment] : []))
    .map((table) => ({
      left: table.box.x + MARGIN,
      width: table.box.width,
      cells: table.rows[0]!.cells.map((cell) => cell.box.width),
      texts: table.rows[0]!.cells.map((cell) => {
        const block = cell.blocks[0]!;
        if (block.kind !== 'paragraph') throw new Error('Expected a paragraph');
        return block.lines[0]!.spans[0]!.box.x + MARGIN;
      }),
    }));
}
const one = (shape: Shape, mode: number | undefined) => place(shape, mode)[0]!;

const EXCEPTION = '<w:tblPrEx><w:tblCellSpacing w:w="7" w:type="dxa"/></w:tblPrEx>';

// Each case gives the inset before the first text, and the captured page x of that text. The
// captured positions are multiples of 0.24pt.
const CAPTURED: readonly (readonly [string, Shape, number, number])[] = [
  ['7 twips of spacing', {}, 5.95, 97.44],
  ['spacing on the table only', { tableOnly: true }, 5.95, 97.44],
  ['an explicit zero spacing', { spacing: 0 }, 5.25, 97.2],
  ['20 twips of spacing', { spacing: 20 }, 7.25, 97.44],
  ['120 twips of spacing', { spacing: 120 }, 17.25, 97.44],
  ['zero cell margins', { margin: 0 }, 1.45, 97.44],
  ['no rules', { size: 0 }, 5.2, 97.44],
  ['1pt rules', { size: 8 }, 6.7, 97.44],
  ['two columns', { columns: 2 }, 5.95, 97.44],
  ['six columns', { columns: 6 }, 5.95, 97.44],
  ['an absolute width', { width: `<w:tblW w:w="${WIDTH}" w:type="dxa"/>` }, 5.95, 97.44],
  ['a row exception', { rowExtra: EXCEPTION }, 5.95, 97.44],
  ['no overlap', { overlap: '<w:tblOverlap w:val="never"/>' }, 5.95, 97.44],
];

describe('mode-14 floating tables with cell spacing start their text at the offset', () => {
  test.each(CAPTURED)('%s', (_name, shape, inset, captured) => {
    const table = one(shape, 14);
    expect(table.texts[0]).toBeCloseTo(OFFSET, 5);
    expect(Math.abs(table.texts[0]! - captured)).toBeLessThan(0.24);
    expect(table.left).toBeCloseTo(OFFSET - inset, 5);
    // The table moves whole: its width and columns match the unmoved table of mode 12.
    const unmoved = one(shape, 12);
    expect(table.width).toBeCloseTo(unmoved.width, 5);
    table.cells.forEach((width, index) => expect(width).toBeCloseTo(unmoved.cells[index]!, 5));
  });

  test('a margin offset of zero starts the text at the margin', () => {
    // The one-twip origin puts zero 0.05pt before the margin.
    const table = one({ position: 'w:horzAnchor="margin" w:tblpX="0"' }, 14);
    expect(table.texts[0]).toBeCloseTo(MARGIN - 0.05, 5);
  });

  test('the second column keeps its distance from the first', () => {
    const [first, second] = one({}, 14).texts;
    expect(Math.abs(second! - first! - 140.88)).toBeLessThan(0.24);
  });

  test('every fragment of a broken table starts at the same offset', () => {
    const fragments = place({ rows: 40 }, 14, 400);
    expect(fragments.length).toBeGreaterThan(1);
    for (const fragment of fragments) expect(fragment.texts[0]).toBeCloseTo(OFFSET, 5);
  });
});

describe('other floating tables with separated borders keep their outer edge', () => {
  test.each([undefined, 11, 12, 15, 16])('mode %p', (mode) => {
    // Mode 15 can place the grid half a side rule inside the outer edge.
    const { left } = one({}, mode);
    expect(left).toBeGreaterThanOrEqual(OFFSET - 1e-5);
    expect(left).toBeLessThanOrEqual(OFFSET + 0.25 + 1e-5);
  });

  const unchanged: readonly (readonly [string, Shape])[] = [
    ['a text anchor', { position: 'w:horzAnchor="text" w:tblpX="148"' }],
    ['a left alignment', { position: 'w:horzAnchor="margin" w:tblpXSpec="left"' }],
    ['a center alignment', { position: 'w:horzAnchor="margin" w:tblpXSpec="center"' }],
    ['a right alignment', { position: 'w:horzAnchor="margin" w:tblpXSpec="right"' }],
    ['AutoFit layout', { fixed: false }],
    ['a percentage width', { width: '<w:tblW w:w="5000" w:type="pct"/>' }],
    ['a table indent', { extra: '<w:tblInd w:w="100" w:type="dxa"/>' }],
    ['a table alignment', { extra: '<w:jc w:val="center"/>' }],
    ['right-to-left columns', { extra: '<w:bidiVisual/>' }],
    ['a skipped first column', { skipFirst: true }],
  ];
  test.each(unchanged)('%s', (_name, shape) => {
    // Mode 12 has no captured output and keeps the outer edge.
    expect(one(shape, 14).left).toBeCloseTo(one(shape, 12).left, 5);
  });
});

test('a table without cell spacing keeps its content on the offset', () => {
  for (const mode of [12, 14]) expect(one({ spacing: null }, mode).texts[0]).toBeCloseTo(OFFSET, 5);
});
