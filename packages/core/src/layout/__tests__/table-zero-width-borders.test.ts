// A `single` table rule can state `w:sz="0"` or no `w:sz`. `w:sz` (CT_Border, ECMA-376 Part 1
// §17.3.4; ST_EighthPointMeasure, §17.18.23) is optional and has no default. In both cases the
// rule paints a quarter-point hairline, and rows and columns reserve no space for it. This applies
// to `w:top` (§17.4.74) and `w:bottom` (§17.4.3) in `w:tcBorders` (CT_TcBorders, §17.4.66) and to
// `w:tblBorders` (CT_TblBorders, §17.4.38). A malformed size keeps the default width.

import { describe, expect, test } from 'bun:test';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { borderEdgeFromAttributes } from '../paragraph-style.ts';
import type { TableCellFragmentRecord, TableFragmentRecord } from '../semantic-records.ts';
import {
  borderExtentPt,
  borderWeight,
  readBorderSide,
  resolveBorderConflict,
} from '../table-borders.ts';
import { lay, load, para, W } from './table-row-keep-fixtures.ts';

const side = (val: string, sz?: string) =>
  readBorderSide({
    kind: 'element',
    namespaceUri: W,
    localName: 'top',
    attributes: [
      { localName: 'val', namespaceUri: W, value: val },
      ...(sz === undefined ? [] : [{ localName: 'sz', namespaceUri: W, value: sz }]),
    ],
    children: [],
  } as never);

describe('the size of a table rule', () => {
  test('a zero or absent size on a single rule paints a hairline and reserves nothing', () => {
    for (const sz of ['0', '00', undefined]) {
      const edge = side('single', sz);
      expect(edge).toEqual({
        state: 'edge',
        style: 'single',
        color: null,
        widthPt: 0.25,
        sizePt: 0,
      });
      expect(borderExtentPt(edge)).toBe(0);
    }
  });

  test('positive sizes keep their width, below the minimum too', () => {
    for (const [sz, widthPt] of [
      ['1', 0.125],
      ['2', 0.25],
      ['3', 0.375],
      ['4', 0.5],
      ['96', 12],
    ] as const)
      expect(side('single', sz)).toEqual({ state: 'edge', style: 'single', color: null, widthPt });
    expect(borderExtentPt(side('single', '2'))).toBe(0.25);
  });

  test('a malformed size keeps the default width', () => {
    for (const sz of ['', ' 0', '-0', '0.0', '0pt', 'zero']) {
      expect(side('single', sz)).toEqual(side('single', '4'));
      expect(borderExtentPt(side('single', sz))).toBe(0.5);
    }
  });

  test('a zero size does not show a cleared side', () => {
    expect(side('none', '0')).toEqual({ state: 'none' });
    expect(side('nil', '0')).toEqual({ state: 'none' });
  });

  test('a zero size on another line style keeps the default width', () => {
    for (const val of ['thick', 'dotted', 'dashed', 'dotDash', 'wave', 'double', 'triple'])
      expect(side(val, '0')).toEqual(side(val));
  });

  test('a rule without a size loses to every sized rule and wins over no border', () => {
    for (const size of ['0', undefined]) {
      const hairline = side('single', size);
      expect(borderWeight(hairline)).toBe(0);
      for (const sized of [side('single', '1'), side('single', '2'), side('dotted', '4')]) {
        expect(resolveBorderConflict(hairline, sized)).toEqual(sized);
        expect(resolveBorderConflict(sized, hairline)).toEqual(sized);
      }
      expect(resolveBorderConflict(hairline, side('none'))).toEqual(hairline);
      expect(resolveBorderConflict(side('nil'), hairline)).toEqual(hairline);
    }
  });

  test('paragraph and page borders keep their own default for zero', () => {
    expect(borderEdgeFromAttributes({ val: 'single', sz: '0' })?.widthPt).toBe(0.5);
  });
});

type Size = number | 'absent' | 'none';
const rule = (name: string, size: Size) =>
  size === 'none'
    ? `<w:${name} w:val="none" w:sz="0" w:space="0" w:color="auto"/>`
    : `<w:${name} w:val="single"${size === 'absent' ? '' : ` w:sz="${size}"`} w:color="000000"/>`;

const ROWS = 6;
/** Equal one-line rows of exact 14pt lines. `sizes` are the direct rules of the three columns. */
function table(sizes: readonly Size[] | null, insideH: Size = 4): string {
  const cells = (row: number) =>
    [0, 1, 2]
      .map((column) => {
        const size = sizes?.[column];
        const direct =
          size === undefined
            ? ''
            : `<w:tcBorders>${rule('top', size)}${rule('bottom', size)}</w:tcBorders>`;
        return (
          `<w:tc><w:tcPr><w:tcW w:w="1800" w:type="dxa"/>${direct}</w:tcPr>` +
          `${para(`r${row}c${column}`)}</w:tc>`
        );
      })
      .join('');
  return (
    '<w:tbl><w:tblPr><w:tblW w:w="5400" w:type="dxa"/>' +
    `<w:tblBorders>${rule('insideH', insideH)}</w:tblBorders><w:tblLayout w:type="fixed"/>` +
    '</w:tblPr><w:tblGrid><w:gridCol w:w="1800"/><w:gridCol w:w="1800"/><w:gridCol w:w="1800"/>' +
    '</w:tblGrid>' +
    `${Array.from({ length: ROWS }, (_, row) => `<w:tr>${cells(row)}</w:tr>`).join('')}</w:tbl>`
  );
}

function place(body: string, mode: number) {
  const part = load(body + para('After'));
  const before = serializeOoxmlPart(part);
  const layout = lay(part, mode);
  // The stated size is a saved value. Layout does not change it.
  expect(serializeOoxmlPart(part)).toBe(before);
  expect(layout.pages).toHaveLength(1);
  const [fragment, after] = layout.pages[0]!.fragments;
  if (fragment?.kind !== 'table' || after?.kind !== 'paragraph') throw new Error('Missing block');
  return { fragment, afterY: after.box.y };
}

/** The top of the content in each cell, by row. */
const contentTops = (fragment: TableFragmentRecord) =>
  fragment.rows.map((row) => row.cells.map((cell) => cell.blocks[0]!.box.y));

/** Every painted horizontal stroke on the page. */
const horizontalStrokes = (fragment: TableFragmentRecord) =>
  fragment.rows.flatMap((row) =>
    row.cells.flatMap((cell, column) =>
      (cell.borders?.strokes ?? [])
        .filter((stroke) => stroke.side === 'top' || stroke.side === 'bottom')
        .map((stroke) => ({
          column,
          x: cell.box.x + stroke.x,
          y: cell.box.y + stroke.y,
          width: stroke.width,
          height: stroke.height,
        }))
    )
  );

const pitches = (fragment: TableFragmentRecord) => {
  const tops = contentTops(fragment).map((row) => row[0]!);
  return tops.slice(1).map((top, index) => Math.round((top - tops[index]!) * 1000) / 1000);
};
const repeated = (pitch: number) => Array.from({ length: ROWS - 1 }, () => pitch);

for (const mode of [14, 15])
  describe(`repeated rows with collapsed rules, mode ${mode}`, () => {
    test('a zero-size middle column lays out as a two-eighth column', () => {
      const zero = place(table([2, 0, 2]), mode);
      const minimum = place(table([2, 2, 2]), mode);

      expect(contentTops(zero.fragment)).toEqual(contentTops(minimum.fragment));
      expect(zero.fragment.rows.map((row) => row.box)).toEqual(
        minimum.fragment.rows.map((row) => row.box)
      );
      expect(zero.afterY).toBe(minimum.afterY);
      // Each boundary adds one 0.25pt rule, so the difference cannot grow down the table.
      expect(pitches(zero.fragment)).toEqual(repeated(14.25));

      const strokes = horizontalStrokes(zero.fragment);
      expect(strokes).toEqual(horizontalStrokes(minimum.fragment));
      expect(new Set(strokes.map((stroke) => stroke.column))).toEqual(new Set([0, 1, 2]));
      for (const stroke of strokes) expect(stroke.height).toBe(0.25);
    });

    test('the widest rule sets the band when the outer columns have no size', () => {
      const zero = place(table([0, 2, 'absent']), mode);
      const minimum = place(table([2, 2, 2]), mode);
      expect(contentTops(zero.fragment)).toEqual(contentTops(minimum.fragment));
      expect(zero.afterY).toBe(minimum.afterY);
      expect(horizontalStrokes(zero.fragment)).toEqual(horizontalStrokes(minimum.fragment));
    });

    test('rules without a size paint hairlines and reserve no height', () => {
      const cleared = place(table(['none', 'none', 'none']), mode);
      expect(pitches(cleared.fragment)).toEqual(repeated(14));
      expect(horizontalStrokes(cleared.fragment)).toEqual([]);
      const across = (fragment: TableFragmentRecord) =>
        horizontalStrokes(fragment).map(({ y: _y, ...stroke }) => stroke);
      const minimum = across(place(table([2, 2, 2]), mode).fragment);
      for (const size of [0, 'absent'] as const) {
        const { fragment, afterY } = place(table([size, size, size]), mode);
        expect(contentTops(fragment)).toEqual(contentTops(cleared.fragment));
        expect(fragment.rows.map((row) => row.box)).toEqual(
          cleared.fragment.rows.map((row) => row.box)
        );
        expect(afterY).toBe(cleared.afterY);
        // The same strokes as two-eighth rules, on rows that stand closer together.
        expect(across(fragment)).toEqual(minimum);
      }
    });

    test('an inside rule of the table without a size paints and reserves no height', () => {
      for (const size of [0, 'absent'] as const) {
        const { fragment } = place(table(null, size), mode);
        expect(pitches(fragment)).toEqual(repeated(14));
        const strokes = horizontalStrokes(fragment);
        expect(new Set(strokes.map((stroke) => stroke.column))).toEqual(new Set([0, 1, 2]));
        for (const stroke of strokes) expect(stroke.height).toBe(0.25);
      }
    });

    test('a wider rule beside one without a size keeps its band', () => {
      expect(pitches(place(table([2, 'absent', 2]), mode).fragment)).toEqual(repeated(14.25));
      expect(pitches(place(table([0, 4, 'absent']), mode).fragment)).toEqual(repeated(14.5));
      expect(pitches(place(table([2, 4, 2]), mode).fragment)).toEqual(repeated(14.5));
    });
  });

const EDGES = ['top', 'left', 'bottom', 'right'] as const;

/** A three by three table whose cells, or whose table properties, state every rule. */
function boxed(size: Size, from: 'cells' | 'table', exact: boolean): string {
  const sides = (names: readonly string[]) => names.map((name) => rule(name, size)).join('');
  const direct = from === 'cells' ? `<w:tcBorders>${sides(EDGES)}</w:tcBorders>` : '';
  const shared =
    from === 'table'
      ? `<w:tblBorders>${sides([...EDGES, 'insideH', 'insideV'])}</w:tblBorders>`
      : '';
  const height = exact ? '<w:trPr><w:trHeight w:val="400" w:hRule="exact"/></w:trPr>' : '';
  const cells = (row: number) =>
    [0, 1, 2]
      .map(
        (column) =>
          `<w:tc><w:tcPr><w:tcW w:w="1800" w:type="dxa"/>${direct}</w:tcPr>` +
          `${para(`r${row}c${column}`)}</w:tc>`
      )
      .join('');
  return (
    `<w:tbl><w:tblPr><w:tblW w:w="5400" w:type="dxa"/>${shared}<w:tblLayout w:type="fixed"/>` +
    '<w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/>' +
    '</w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="1800"/><w:gridCol w:w="1800"/>' +
    '<w:gridCol w:w="1800"/></w:tblGrid>' +
    `${[0, 1, 2].map((row) => `<w:tr>${height}${cells(row)}</w:tr>`).join('')}</w:tbl>`
  );
}

/** The painted thickness of each rule a cell draws on one side. */
function thickness(cell: TableCellFragmentRecord, name: (typeof EDGES)[number]): number[] {
  const strokes = (cell.borders?.strokes ?? []).filter((stroke) => stroke.side === name);
  if (strokes.length)
    return strokes.map((stroke) =>
      name === 'top' || name === 'bottom' ? stroke.height : stroke.width
    );
  const edge = cell.borders?.[name];
  return edge ? [edge.widthPt] : [];
}

/** Each grid line beside every cell: its own rule, or the rule of the neighbor that owns it. */
function gridLines(fragment: TableFragmentRecord): number[][] {
  const cellAt = (row: number, column: number) => fragment.rows[row]?.cells[column];
  const at = (row: number, column: number, name: (typeof EDGES)[number]) => {
    const cell = cellAt(row, column);
    return cell ? thickness(cell, name) : [];
  };
  return fragment.rows.flatMap((row, r) =>
    row.cells.flatMap((_, c) => [
      [...at(r, c, 'top'), ...at(r - 1, c, 'bottom')],
      [...at(r, c, 'bottom'), ...at(r + 1, c, 'top')],
      [...at(r, c, 'left'), ...at(r, c - 1, 'right')],
      [...at(r, c, 'right'), ...at(r, c + 1, 'left')],
    ])
  );
}

for (const mode of [11, 14, 15])
  for (const from of ['cells', 'table'] as const)
    for (const exact of [false, true])
      test(`rules without a size on every side, mode ${mode}, ${from}, exact ${exact}`, () => {
        const positions = (fragment: TableFragmentRecord) =>
          fragment.rows.map((row) => ({
            row: row.box,
            cells: row.cells.map((cell) => [cell.box, cell.blocks[0]!.box]),
          }));
        const cleared = place(boxed('none', from, exact), mode);
        expect(gridLines(cleared.fragment).flat()).toEqual([]);
        for (const size of [0, 'absent'] as const) {
          const { fragment, afterY } = place(boxed(size, from, exact), mode);
          // Text, rows, and the block below stand where they do without any rule.
          expect(positions(fragment)).toEqual(positions(cleared.fragment));
          expect(afterY).toBe(cleared.afterY);
          for (const line of gridLines(fragment)) {
            expect(line.length).toBeGreaterThan(0);
            for (const width of line) expect(width).toBe(0.25);
          }
        }
      });
