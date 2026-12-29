// Side rules of a floating table before compatibility mode 15.
//
// w:tblpPr (CT_TblPPr, ECMA-376 Part 1 §17.4.57) positions a table with an absolute w:tblW
// (CT_TblWidth, §17.4.63). Its w:tblBorders (CT_TblBorders, §17.4.38) or w:tcBorders
// (CT_TcBorders, §17.4.66) center on the grid lines. Each side takes the larger of half its
// rule and its margin (w:tblCellMar, CT_TblCellMar, §17.4.42; w:tcMar, CT_TcMar, §17.4.68).
//
// The expected positions and fit limits are captured output for three 108pt columns.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlElement } from '@docx-editor.dev/core/store';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '../semantic-layout.ts';
import { framedTableAsFloat } from '../framed-table-float.ts';
import type { TableFragmentRecord } from '../semantic-records.ts';
import { readTableStructure } from '../semantic-table.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const COLUMN = 2160;
const LEGACY = [undefined, 12, 14] as const;
/** The first text in points: w:tblpX 1620 less its one-twip origin. */
const TEXT_X = 80.95;
const PAGE_X = 'w:horzAnchor="page" w:vertAnchor="page" w:tblpX="1620" w:tblpY="1500"';

/** A rule size in eighths of a point, `null` for a `nil` side, `undefined` for no element. */
type Rule = number | null | undefined;
const edge = (name: string, size: Rule, style = 'single') =>
  size === undefined
    ? ''
    : size === null
      ? `<w:${name} w:val="nil"/>`
      : `<w:${name} w:val="${style}" w:sz="${size}" w:space="0" w:color="auto"/>`;
const p = (text = 'Text', props = '') =>
  `<w:p><w:pPr>${props}</w:pPr><w:r><w:rPr><w:sz w:val="24"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;

interface Shape {
  /** The `w:tblpPr` attributes, or `null` for a table in flow. */
  readonly position?: string | null;
  /** Left and right default cell margins in twips. */
  readonly margin?: number;
  /** Left, inside and right rules. */
  readonly rules?: readonly [Rule, Rule, Rule];
  readonly style?: string;
  /** State the rules on the cells and not on the table. */
  readonly direct?: boolean;
  readonly autofit?: boolean;
  readonly widthType?: string;
  /** Extra `w:tblPr` children. */
  readonly extra?: string;
  /** The content of the three cells. */
  readonly cells?: readonly string[];
  readonly rows?: string;
}

function document(shape: Shape = {}) {
  const { margin = 0, rules = [8, 8, 8], style = 'single', extra = '' } = shape;
  const [left, inside, right] = rules;
  const position = shape.position === undefined ? PAGE_X : shape.position;
  const sides = [left, inside, inside, right];
  const cell = (content: string, index: number) => {
    const own = shape.direct
      ? `<w:tcBorders>${edge('left', sides[index]!, style)}${edge('right', sides[index + 1]!, style)}</w:tcBorders>`
      : '';
    return `<w:tc><w:tcPr><w:tcW w:w="${COLUMN}" w:type="dxa"/>${own}</w:tcPr>${content}</w:tc>`;
  };
  const xml =
    '<w:tbl><w:tblPr>' +
    (position === null
      ? ''
      : `<w:tblpPr w:leftFromText="180" w:rightFromText="180" ${position}/>`) +
    `<w:tblW w:w="${shape.widthType === 'pct' ? 5000 : 3 * COLUMN}" w:type="${shape.widthType ?? 'dxa'}"/>${extra}` +
    (shape.direct
      ? ''
      : `<w:tblBorders>${edge('left', left, style)}${edge('right', right, style)}${edge('insideV', inside, style)}</w:tblBorders>`) +
    (shape.autofit ? '' : '<w:tblLayout w:type="fixed"/>') +
    `<w:tblCellMar><w:left w:w="${margin}" w:type="dxa"/><w:right w:w="${margin}" w:type="dxa"/></w:tblCellMar></w:tblPr>` +
    `<w:tblGrid>${`<w:gridCol w:w="${COLUMN}"/>`.repeat(3)}</w:tblGrid>` +
    (shape.rows ?? `<w:tr>${(shape.cells ?? [p(), p(), p()]).map(cell).join('')}</w:tr>`) +
    '</w:tbl>';
  const parsed = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${xml}${p('After')}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.part;
}

function structure(shape: Shape, mode?: number) {
  const body = document(shape).root.children.find((node) => node.kind === 'body') as OoxmlElement;
  const table = framedTableAsFloat(body.children[0] as OoxmlElement);
  return readTableStructure(table, 468, 0, undefined, 'proposed', undefined, mode)!;
}

const PAGE_MARGIN = 72;
const optionsFor = (mode?: number) => ({
  measurer: createFixedMeasurer(11, 12),
  session: createLayoutSession(),
  geometry: { width: 612, height: 792, margin: { top: 72, right: 72, bottom: 72, left: 72 } },
  ...(mode === undefined ? {} : { compatibilityMode: mode }),
});
function render(shape: Shape, mode?: number): TableFragmentRecord {
  return layoutSemanticDocument(document(shape), 0, optionsFor(mode))
    .pages.flatMap((page) => page.fragments)
    .find((fragment): fragment is TableFragmentRecord => fragment.kind === 'table')!;
}
function lines(table: TableFragmentRecord, cell: number, row = 0) {
  const block = table.rows[row]!.cells[cell]!.blocks[0]!;
  if (block.kind !== 'paragraph') throw new Error('Expected a paragraph');
  return block.lines;
}
/** The page x of the first glyph and of the end of the text in one cell. */
function textAt(table: TableFragmentRecord, cell: number, row = 0) {
  const spans = lines(table, cell, row)[0]!.spans;
  const last = spans.at(-1)!.box;
  return { start: spans[0]!.box.x + PAGE_MARGIN, end: last.x + last.width + PAGE_MARGIN };
}
function strokeAt(table: TableFragmentRecord, cell: number, side: 'left' | 'right') {
  const box = table.rows[0]!.cells[cell]!;
  const stroke = box.borders!.strokes!.find((item) => item.side === side)!;
  return { x: box.box.x + stroke.x + PAGE_MARGIN, width: stroke.width };
}

describe('legacy floating tables with single side rules', () => {
  for (const mode of LEGACY) {
    for (const margin of [0, 108]) {
      test(`mode ${mode}, margin ${margin}: text, cells and strokes share the grid lines`, () => {
        const jc = (value: string) => p('Text', `<w:jc w:val="${value}"/>`);
        const inset = Math.max(margin / 20, 0.5);
        for (const variant of [{}, { direct: true }, { autofit: true }]) {
          const cells = [p(), jc('center'), jc('right')];
          const table = render({ ...variant, margin, cells }, mode);
          // The first text keeps the position; the grid starts one inset before it.
          const grid = TEXT_X - inset;
          expect(table.box.x + PAGE_MARGIN).toBeCloseTo(grid, 6);
          expect(table.box.width).toBeCloseTo(324, 6);
          expect(textAt(table, 0).start).toBeCloseTo(TEXT_X, 6);
          const middle = textAt(table, 1);
          expect((middle.start + middle.end) / 2).toBeCloseTo(grid + 162, 6);
          expect(textAt(table, 2).end).toBeCloseTo(grid + 324 - inset, 6);
          expect(strokeAt(table, 0, 'left')).toEqual({
            x: expect.closeTo(grid - 0.5, 6),
            width: 1,
          });
          const right = strokeAt(table, 2, 'right');
          expect(right.x + right.width / 2).toBeCloseTo(grid + 324, 6);
        }
      });
    }
  }

  test('anchors, alignments and the table indent keep the first text on the position', () => {
    for (const mode of LEGACY) {
      for (const [anchor, origin] of [
        ['page', 0],
        ['margin', 72],
        ['text', 72],
      ] as const) {
        const at = (attributes: string, extra = '') =>
          textAt(
            render(
              {
                extra,
                position: `w:horzAnchor="${anchor}" w:vertAnchor="text" w:tblpY="1" ${attributes}`,
              },
              mode
            ),
            0
          ).start;
        expect(at('w:tblpX="400"')).toBeCloseTo(origin + 19.95, 6);
        expect(at('w:tblpXSpec="left"')).toBeCloseTo(origin, 6);
        expect(at('w:tblpX="400"', '<w:tblInd w:w="200" w:type="dxa"/>')).toBeCloseTo(
          origin + 29.95,
          6
        );
      }
    }
  });

  test('a centered frame keeps its grid in the middle of the page', () => {
    const position = 'w:horzAnchor="page" w:vertAnchor="page" w:tblpXSpec="center" w:tblpY="1500"';
    for (const mode of LEGACY) {
      for (const autofit of [false, true]) {
        for (const [margin, start] of [
          [0, 144.5],
          [108, 149.4],
        ] as const) {
          const table = render({ position, margin, autofit }, mode);
          expect(strokeAt(table, 0, 'left').x).toBeCloseTo(143.5, 6);
          expect(textAt(table, 0).start).toBeCloseTo(start, 6);
        }
      }
    }
  });

  // Three 12pt glyphs need 720 twips. The indents leave 720 + delta plus both cell margins.
  test.each([
    [0, [8, 8, 8], [20, 20, 20]],
    [5, [8, 8, 8], [10, 10, 10]],
    [10, [8, 8, 8], [0, 0, 0]],
    [108, [8, 8, 8], [0, 0, 0]],
    [0, [4, 8, 12], [15, 20, 25]],
    [0, [12, 8, 4], [25, 20, 15]],
    // A missing side has no rule, so it takes no room beside its margin.
    [0, [8, null, null], [10, 0, 0]],
    [0, [null, 8, null], [10, 20, 10]],
    [0, [null, null, 8], [0, 0, 10]],
    [0, [8, undefined, undefined], [10, 0, 0]],
    [0, [undefined, 8, undefined], [10, 20, 10]],
    [0, [undefined, undefined, 8], [0, 0, 10]],
    [108, [8, null, null], [0, 0, 0]],
    [108, [null, 8, null], [0, 0, 0]],
    [108, [null, null, 8], [0, 0, 0]],
  ] as const)('margin %p with rules %p holds a line from %p twips', (margin, rules, limits) => {
    const cells = (offset: number) =>
      limits.map((limit) => {
        const right = COLUMN - 2 * margin - 720 - 228 - (limit + offset);
        return p('一二三', `<w:ind w:left="228" w:right="${right}"/>`);
      });
    for (const mode of LEGACY) {
      for (const direct of [false, true]) {
        const fits = render({ margin, rules, direct, cells: cells(0) }, mode);
        const wraps = render({ margin, rules, direct, cells: cells(-1) }, mode);
        for (const cell of [0, 1, 2]) {
          expect(lines(fits, cell)).toHaveLength(1);
          expect(lines(wraps, cell)).toHaveLength(2);
        }
      }
    }
  });

  test('a missing side moves neither the grid nor the other rules', () => {
    for (const mode of LEGACY) {
      for (const none of [null, undefined]) {
        for (const direct of [false, true]) {
          for (const margin of [0, 108]) {
            for (const [rules, side, cell] of [
              [[8, none, none], 'left', 0],
              [[none, 8, none], 'right', 0],
              [[none, none, 8], 'right', 2],
            ] as const) {
              const table = render({ rules, direct, margin }, mode);
              // Only the left rule of the first cell can move the grid, by its inner half.
              const grid = TEXT_X - Math.max(margin / 20, side === 'left' ? 0.5 : 0);
              expect(table.box.x + PAGE_MARGIN).toBeCloseTo(grid, 6);
              expect(textAt(table, 0).start).toBeCloseTo(TEXT_X, 6);
              const inner = Math.max(margin / 20, rules[1] === 8 ? 0.5 : 0);
              expect(textAt(table, 1).start).toBeCloseTo(grid + 108 + inner, 6);
              expect(textAt(table, 2).start).toBeCloseTo(grid + 216 + inner, 6);
              const stroke = strokeAt(table, cell, side);
              const line = side === 'left' ? 0 : (cell + 1) * 108;
              expect(stroke.x + stroke.width / 2).toBeCloseTo(grid + line, 6);
            }
          }
        }
      }
    }
  });

  test('merged cells share the same grid lines', () => {
    const cell = (props: string, text: string) =>
      `<w:tc><w:tcPr>${props}</w:tcPr>${p(text)}</w:tc>`;
    const rows =
      `<w:tr>${cell('<w:gridSpan w:val="2"/>', 'Wide')}${cell('<w:vMerge w:val="restart"/>', 'Tall')}</w:tr>` +
      `<w:tr>${cell('', 'One')}${cell('', 'Two')}${cell('<w:vMerge/>', '')}</w:tr>`;
    for (const mode of LEGACY) {
      const table = render({ rows }, mode);
      expect(textAt(table, 0).start).toBeCloseTo(TEXT_X, 6);
      expect(textAt(table, 1).start).toBeCloseTo(TEXT_X + 216, 6);
      expect(textAt(table, 0, 1).start).toBeCloseTo(TEXT_X, 6);
      expect(textAt(table, 1, 1).start).toBeCloseTo(TEXT_X + 108, 6);
      expect(strokeAt(table, 0, 'right').x).toBeCloseTo(TEXT_X - 1 + 216, 6);
    }
  });

  test('a warm layout repeats the cold one', () => {
    const part = document({ rules: [4, 8, 12] });
    const options = optionsFor(12);
    const cold = layoutSemanticDocument(part, 1, options);
    expect(layoutSemanticDocument(part, 1, options).pages).toEqual(cold.pages);
  });
});

test('shapes without evidence keep the full-rule inset', () => {
  const shared = (shape: Shape, mode?: number) =>
    structure(shape, mode).rows.some((row) => row.cells.some((cell) => cell.centeredSideRules));
  expect(shared({}, 12)).toBe(true);
  for (const shape of [
    { style: 'double' },
    { style: 'dashed' },
    { style: 'dotted' },
    { style: 'thick' },
    { extra: '<w:bidiVisual/>' },
    { extra: '<w:tblCellSpacing w:w="20" w:type="dxa"/>' },
    { widthType: 'auto' },
    // A zero-size rule paints a hairline and reserves no width.
    { rules: [8, 0, 0] as const },
    // One compound or dashed rule is enough to keep the whole table.
    { rules: [8, null, null] as const, style: 'double' },
    { rules: [null, null, 8] as const, style: 'dashed' },
    // No side shows a rule.
    { rules: [null, null, null] as const },
    { rules: [undefined, undefined, undefined] as const },
    // The first row skips the last grid column.
    {
      rows: `<w:tr>${`<w:tc>${p()}</w:tc>`.repeat(2)}</w:tr><w:tr>${`<w:tc>${p()}</w:tc>`.repeat(3)}</w:tr>`,
    },
  ] satisfies Shape[])
    expect(shared(shape, 12)).toBe(false);
  // Mode 15 has its own placement for the same table.
  expect(structure({}, 15).outerRuleOffsetPt).toBe(0.5);
  expect(structure({}, 12).outerRuleOffsetPt).toBeUndefined();
  // A w:framePr position (CT_FramePr, §17.3.1.11) keeps its own origin.
  const frame = p(
    'Text',
    '<w:framePr w:w="6480" w:hAnchor="page" w:vAnchor="page" w:x="1620" w:y="1500"/>'
  );
  const framed = structure({ position: null, cells: [frame, frame, frame] }, 12);
  expect(framed.float?.fromTextFrame).toBe(true);
  expect(framed.rows[0]!.cells[0]!.centeredSideRules).toBeUndefined();
});
