import { expect, test } from 'bun:test';
import { createSessionBreakCache } from '../layout-cache.ts';
import {
  createTableBorderOwnershipBudget,
  resolveTableCellBorderGrid,
  type BorderGridCell,
  type BorderGridGeometry,
  type TableBorderBox,
} from '../table-borders.ts';
import { fragmentBorders } from '../table-fragment-borders.ts';

const none = { state: 'omitted' } as const;
const edge = { state: 'edge', style: 'single', color: null, widthPt: 1 } as const;
const borders = { left: none, top: none, right: none, bottom: none };
const table: TableBorderBox = { ...borders, insideH: edge, insideV: edge };
const row: BorderGridCell[] = [0, 1].map((gridColumn) => ({
  gridColumn,
  gridSpan: 1,
  vMergeContinue: false,
  borders,
}));
const grid = [row, row];
const rect = { width: 30, height: 18 };
const geometry: BorderGridGeometry = {
  columnWidthsPt: [30, 30],
  rowBands: [
    { y: 0, height: 18 },
    { y: 18, height: 18 },
  ],
  cellBoxes: [
    [rect, rect],
    [rect, rect],
  ],
  collapsedHorizontal: true,
};

test('reusing a painted grid consumes its full interval budget and honors subsequent limits', () => {
  const cache = createSessionBreakCache();
  const read = (limit: number) => {
    const budget = createTableBorderOwnershipBudget(limit);
    const used = fragmentBorders(cache, 'row', grid, table, geometry, budget);
    const reference = createTableBorderOwnershipBudget(limit);
    expect(used).toEqual(
      resolveTableCellBorderGrid(grid, table, 2, geometry, undefined, reference)
    );
    expect(budget).toEqual(reference);
    return used;
  };
  read(9);
  const truncated = read(2);
  const complete = read(9);
  expect(complete).not.toBe(truncated);
  expect(read(7)).toBe(complete);
  expect(read(1)).not.toBe(complete);
  expect(read(4)).not.toBe(complete);
  cache.clear();
  expect(read(9)).not.toBe(complete);
});

test('a border, merge, spacing, or geometry change invalidates a painted grid', () => {
  const cache = createSessionBreakCache();
  const read = (rows = grid, sides = table, boxes = geometry) => {
    const actual = fragmentBorders(
      cache,
      'row',
      rows,
      sides,
      boxes,
      createTableBorderOwnershipBudget()
    );
    expect(actual).toEqual(resolveTableCellBorderGrid(rows, sides, 2, boxes));
    return actual;
  };
  read();
  let previous = read();
  expect(read(grid.map((row) => row.map((cell) => ({ ...cell }))))).toBe(previous);
  for (const change of [
    { borders: { ...borders, bottom: edge } },
    { mergeRowSpan: 2 },
    { rowTableBorders: { ...table, insideH: none } },
  ]) {
    const updated = read([[{ ...row[0]!, ...change }, row[1]!], row]);
    expect(updated).not.toBe(previous);
    previous = read();
  }
  expect(read(grid, { ...table, insideV: none })).not.toBe(previous);
  for (const change of [
    { centeredSideRules: true },
    { outerBottomInsetReserved: true },
    { height: 36 },
  ]) {
    previous = read();
    expect(
      read(grid, table, {
        ...geometry,
        cellBoxes: [
          [{ ...rect, ...change }, rect],
          [rect, rect],
        ],
      })
    ).not.toBe(previous);
  }
  previous = read();
  expect(read(grid, table, { ...geometry, collapsedHorizontal: false })).not.toBe(previous);
  previous = read();
  expect(read(grid, table, { ...geometry, columnWidthsPt: [40, 20] })).not.toBe(previous);
});

test('overlapping cells cannot extend the final interval after the budget runs out', () => {
  const cache = createSessionBreakCache();
  const overlap = [row, [{ ...row[0]!, gridSpan: 2 }, row[1]!]];
  const read = (limit: number) =>
    fragmentBorders(
      cache,
      'row',
      overlap,
      table,
      geometry,
      createTableBorderOwnershipBudget(limit)
    );
  read(10);
  const whole = read(10);
  const clipped = resolveTableCellBorderGrid(
    overlap,
    table,
    2,
    geometry,
    undefined,
    createTableBorderOwnershipBudget(3)
  );
  expect(whole).not.toEqual(clipped);
  expect(read(3)).toEqual(clipped);
  expect(read(4)).toBe(whole);
});
