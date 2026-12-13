import { preparedKeyScope } from './prepared-block-memo.ts';
import {
  resolveTableCellBorderGrid,
  type BorderGridCell,
  type BorderGridGeometry,
  type ResolvedCellBorders,
  type TableBorderBox,
  type TableBorderOwnershipBudget,
} from './table-borders.ts';

type Grid = readonly (readonly BorderGridCell[])[];
interface Entry {
  readonly grid: Grid;
  readonly table: TableBorderBox;
  readonly geometry: BorderGridGeometry;
  readonly result: ResolvedCellBorders[][];
  readonly intervals: number;
  readonly weight: number;
}
interface Store {
  readonly entries: Map<string, Entry>;
  readonly seen: Set<string>;
  weight: number;
}
const recent = new WeakMap<object, Store>();
// Bound retained input and output records per editing surface. Keep no
// document nodes, layout callbacks, or page records. The cache generation
// changes when the owner clears the paragraph cache.
const MAX_RECORDS = 49152;
const MAX_KEYS = 512;

function weightOf(result: readonly (readonly ResolvedCellBorders[])[], columns: number): number {
  let weight = columns + result.length;
  for (const row of result) {
    for (const cell of row) {
      weight += 1 + (cell.strokes?.length ?? 0) + (cell.edgeSegments?.length ?? 0);
      if (weight > MAX_RECORDS) return weight;
    }
  }
  return weight;
}

// A match needs the same w:tblBorders (CT_TblBorders, ECMA-376 Part 1
// §17.4.38), w:tcBorders (CT_TcBorders, §17.4.66), merged spans and all
// geometry. Compare only internal immutable border inputs, not cell text.
function matches(entry: Entry, grid: Grid, table: TableBorderBox, geometry: BorderGridGeometry) {
  const old = entry.geometry;
  if (
    entry.table !== table ||
    entry.grid.length !== grid.length ||
    old.columnWidthsPt !== geometry.columnWidthsPt ||
    old.collapsedHorizontal !== geometry.collapsedHorizontal
  )
    return false;
  for (let i = 0; i < grid.length; i++) {
    const row = grid[i]!;
    const prior = entry.grid[i]!;
    const band = geometry.rowBands[i]!;
    const last = old.rowBands[i]!;
    if (row.length !== prior.length || band.y !== last.y || band.height !== last.height)
      return false;
    for (let j = 0; j < row.length; j++) {
      const cell = row[j]!;
      const prev = prior[j]!;
      const box = geometry.cellBoxes[i]![j]!;
      const was = old.cellBoxes[i]![j]!;
      if (
        cell.gridColumn !== prev.gridColumn ||
        cell.gridSpan !== prev.gridSpan ||
        cell.vMergeContinue !== prev.vMergeContinue ||
        cell.mergeRowSpan !== prev.mergeRowSpan ||
        cell.borders !== prev.borders ||
        cell.rowTableBorders !== prev.rowTableBorders ||
        box.width !== was.width ||
        box.height !== was.height ||
        box.outerBottomInsetReserved !== was.outerBottomInsetReserved ||
        box.centeredSideRules !== was.centeredSideRules ||
        box.centeredSidePaint !== was.centeredSidePaint
      )
        return false;
    }
  }
  return true;
}

export function fragmentBorders(
  cache: { readonly retainAcrossPasses?: boolean } | undefined,
  id: string,
  grid: Grid,
  table: TableBorderBox,
  geometry: BorderGridGeometry,
  budget?: TableBorderOwnershipBudget
): ResolvedCellBorders[][] {
  const columns = geometry.columnWidthsPt.length;
  const calculate = () =>
    resolveTableCellBorderGrid(grid, table, columns, geometry, undefined, budget);
  const scope = cache?.retainAcrossPasses && preparedKeyScope(cache);
  if (!scope || !budget || grid.length < 2 || budget.intervalsRemaining <= 0) return calculate();
  let store = recent.get(scope);
  if (!store) recent.set(scope, (store = { entries: new Map(), seen: new Set(), weight: 0 }));
  const key = id + ':' + geometry.rowBands[0]!.y + ':' + grid.length;
  const entry = store.entries.get(key);
  // One-shot opens need no second copy of the grid.
  if (!entry && !store.seen.has(key)) {
    if (store.seen.size >= MAX_KEYS) store.seen.clear();
    store.seen.add(key);
    return calculate();
  }
  const before = budget.intervalsRemaining;
  // Keep one interval in reserve. For overlapping cells the resolver can
  // extend its last interval only while some budget remains.
  if (entry && before > entry.intervals && matches(entry, grid, table, geometry)) {
    // Charge the same intervals as a new resolution. Later tables must
    // encounter exactly the same remaining ownership budget.
    budget.intervalsRemaining -= entry.intervals;
    return entry.result;
  }
  const result = calculate();
  // A truncated ownership index cannot prove the answer for a later pass.
  if (budget.intervalsRemaining > 0) {
    const intervals = before - budget.intervalsRemaining;
    const weight = weightOf(result, columns);
    if (weight > MAX_RECORDS) return result;
    if (entry) store.weight -= entry.weight;
    if (store.entries.size >= MAX_KEYS || store.weight + weight > MAX_RECORDS) {
      store.entries.clear();
      store.weight = 0;
    }
    store.weight += weight;
    store.entries.set(key, { grid, table, geometry, intervals, result, weight });
  }
  return result;
}
