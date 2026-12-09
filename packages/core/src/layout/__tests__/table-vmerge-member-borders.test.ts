// Borders of a vertically merged cell come from each member of the merge.
//
// A `w:vMerge` group (ECMA-376 Part 1 §17.4.84) keeps every member's own `w:tcBorders`
// (§17.4.66): the restart cell gives the top edge, the member in each row gives the left and
// right edges beside that row, and the last member gives the bottom edge.

import { describe, expect, test } from 'bun:test';
import {
  resolveTableCellBorderGrid,
  type BorderGridCell,
  type CellBorderBox,
  type TableBorderBox,
  type TableBorderSide,
} from '../table-borders.ts';

const single: TableBorderSide = {
  state: 'edge',
  style: 'single',
  color: '000000',
  widthPt: 0.5,
};
const double: TableBorderSide = {
  state: 'edge',
  style: 'single',
  line: 'double',
  color: '000000',
  widthPt: 1.5,
  sizePt: 0.5,
};
const nil: TableBorderSide = { state: 'none' };
const omitted: TableBorderSide = { state: 'omitted' };

function box(partial: Partial<CellBorderBox> = {}): CellBorderBox {
  return { top: omitted, left: omitted, bottom: omitted, right: omitted, ...partial };
}

const noTableBorders: TableBorderBox = {
  top: omitted,
  left: omitted,
  bottom: omitted,
  right: omitted,
  insideH: omitted,
  insideV: omitted,
};
const gridTableBorders: TableBorderBox = {
  top: single,
  left: single,
  bottom: single,
  right: single,
  insideH: single,
  insideV: single,
};

function plain(gridColumn: number, borders = box()): BorderGridCell {
  return { gridColumn, gridSpan: 1, vMergeContinue: false, borders, mergeRowSpan: 1 };
}
function restart(span: number, borders = box()): BorderGridCell {
  return { gridColumn: 0, gridSpan: 1, vMergeContinue: false, borders, mergeRowSpan: span };
}
function continuation(borders = box()): BorderGridCell {
  return { gridColumn: 0, gridSpan: 1, vMergeContinue: true, borders, mergeRowSpan: 1 };
}

/** A three-column table whose first column merges `members.length` rows, then one plain row. */
function mergedFirstColumn(
  members: readonly CellBorderBox[],
  table: TableBorderBox,
  neighbors: readonly CellBorderBox[] = [],
  below: CellBorderBox = box()
) {
  const rows: BorderGridCell[][] = members.map((borders, index) => [
    index === 0 ? restart(members.length, borders) : continuation(borders),
    plain(1, neighbors[index] ?? box()),
    plain(2),
  ]);
  rows.push([plain(0, below), plain(1), plain(2)]);
  return resolveTableCellBorderGrid(rows, table, 3)[0]![0]!;
}

/** The painted segments of one side, as `[startRow-or-column, endRow-or-column, style]`. */
function segments(cell: ReturnType<typeof mergedFirstColumn>, side: string) {
  return (cell.edgeSegments ?? [])
    .filter((segment) => segment.side === side)
    .map((segment) => [segment.gridStart, segment.gridEnd, segment.edge.line ?? 'single']);
}

describe('vertically merged cell borders', () => {
  test('the bottom edge comes from the last member, not the restart cell', () => {
    // The restart cell states no bottom; the continuation draws one.
    const drawn = mergedFirstColumn([box(), box({ bottom: single })], noTableBorders);
    expect(segments(drawn, 'bottom')).toEqual([[0, 1, 'single']]);

    // A bottom on the restart cell alone draws nothing below the merged cell.
    const ignored = mergedFirstColumn([box({ bottom: single }), box()], noTableBorders);
    expect(segments(ignored, 'bottom')).toEqual([]);
  });

  test('a nil bottom on the last member suppresses the inside horizontal border', () => {
    const cell = mergedFirstColumn(
      [box({ right: single }), box({ bottom: nil, left: nil, right: nil })],
      gridTableBorders,
      [box({ left: nil }), box({ left: nil })],
      box({ top: nil })
    );
    expect(segments(cell, 'bottom')).toEqual([]);
  });

  test('left and right edges resolve per row from that row’s member', () => {
    const cell = mergedFirstColumn(
      [box({ right: single }), box({ bottom: nil, left: nil, right: nil })],
      gridTableBorders,
      [box({ left: nil }), box({ left: nil })]
    );
    expect(segments(cell, 'right')).toEqual([[0, 1, 'single']]);
    expect(segments(cell, 'left')).toEqual([[0, 1, 'single']]);
  });

  test('a middle member draws its own side edge, and the last its own bottom', () => {
    const cell = mergedFirstColumn(
      [box({ top: single }), box({ right: single }), box({ bottom: double })],
      noTableBorders
    );
    expect(segments(cell, 'top')).toEqual([[0, 1, 'single']]);
    expect(segments(cell, 'right')).toEqual([[1, 2, 'single']]);
    expect(segments(cell, 'bottom')).toEqual([[0, 1, 'double']]);
  });

  test('a continuation’s top edge is interior and draws nothing', () => {
    const cell = mergedFirstColumn([box(), box({ top: single, bottom: single })], noTableBorders);
    expect(segments(cell, 'top')).toEqual([]);
    expect(segments(cell, 'bottom')).toEqual([[0, 1, 'single']]);
  });
});
