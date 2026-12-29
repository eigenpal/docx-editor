// Measure closed vertical merges as one kept row group, without publishing layout effects.
import type { SemanticTableRow, SemanticTableStructure } from './semantic-table.ts';
import {
  layoutRowFragment,
  measureRowHeight,
  type TableFlowDeps,
} from './semantic-table-layout.ts';
import { closingCellSpacingPt } from './table-cell-spacing.ts';
import { vMergePlanFor } from './table-vmerge-plan.ts';
import { measuringFlowDeps } from './table-probe-deps.ts';
import { firstRowContentDeps } from './table-fragment-content-insets.ts';

/**
 * Heights of a closed group, with merged heads removed from their individual row heights.
 * A merge entering or leaving the group has no complete measurement here and is declined.
 * `fits` stops the walk, with no answer, at the first row that ends too low.
 */
export function measureKeptMergeRows(
  structure: SemanticTableStructure,
  rows: readonly SemanticTableRow[],
  start: number,
  end: number,
  left: number,
  deps: TableFlowDeps,
  heightOf: (index: number) => number,
  fits?: (bottom: number) => boolean
): readonly number[] | null {
  if (deps.pageExclusionZones?.().length) return null;
  if (rows[start]!.cells.some((cell) => cell.vMergeContinue)) return null;
  if (rows[end + 1]?.cells.some((cell) => cell.vMergeContinue)) return null;
  const group = rows.slice(start, end + 1);
  const first = group[0]!;
  const atTableStart = first === structure.rows[0];
  const firstRow = (row: SemanticTableRow) => atTableStart && row === first;
  const probeDeps = { ...deps, pageExclusionZones: undefined };
  const plan = vMergePlanFor(structure, left, 0, probeDeps, group, firstRow);
  if (!plan) return null;
  const heights: number[] = [];
  let top = 0;
  for (let index = 0; index < group.length; index += 1) {
    for (const span of plan.spansAt(index)) plan.accept(span, top);
    const row = group[index]!;
    const rowDeps = firstRow(row) ? firstRowContentDeps(structure, row, probeDeps) : probeDeps;
    let options = plan.rowOptions(index);
    let height: number;
    if (options) {
      const place = () =>
        layoutRowFragment(
          row,
          structure.columnWidthsPt,
          left,
          top,
          false,
          0,
          measuringFlowDeps(rowDeps, true),
          structure.cellSpacingPt,
          options
        );
      let placed = place();
      if (placed.remainder !== null) {
        plan.withdrawAt(index);
        options = plan.rowOptions(index);
        placed = place();
      }
      height = placed.record.box.height;
    } else {
      height = heightOf(start + index);
    }
    heights.push(height);
    top += height;
    if (fits && !fits(top)) return null;
  }
  return heights;
}

/** Cells of the row that a cell of the next row continues, as a probe detaches them. */
function mergeHeadsAt(
  rows: readonly SemanticTableRow[],
  index: number
): ReadonlyMap<string, number> | undefined {
  const columns = new Set<number>();
  for (const cell of rows[index + 1]?.cells ?? [])
    if (cell.vMergeContinue) columns.add(cell.gridColumn);
  if (columns.size === 0) return undefined;
  const heads = rows[index]!.cells.filter(
    (cell) => !cell.vMergeContinue && columns.has(cell.gridColumn)
  );
  return heads.length > 0 ? new Map(heads.map((cell) => [cell.id, Infinity])) : undefined;
}

/**
 * Height of a whole table whose vertical merges (`w:vMerge`, `CT_VMerge`, ECMA-376 Part 1
 * §17.4.84) share their text among the rows they cover, as unbroken placement lays them out.
 * `undefined` when no merge applies, or when this measurement cannot answer: beside a wrapping
 * object, or with a merge that crosses the end of the header rows.
 *
 * The first walk leaves merged text out, so each row has its least height. Rows past
 * `stopAfter` prove overflow there and return Infinity, before a merge reads all its rows.
 */
export function mergedTableHeight(
  structure: SemanticTableStructure,
  deps: TableFlowDeps,
  stopAfter = Infinity
): number | undefined {
  const { rows } = structure;
  const continues = (row: SemanticTableRow) => row.cells.some((cell) => cell.vMergeContinue);
  if (!rows.some(continues) || continues(rows[0]!)) return undefined;
  if (deps.pageExclusionZones?.().length) return undefined;
  // Placement plans the header rows and the body rows apart, so neither plan holds this merge.
  const body = rows.findIndex((row) => !row.isHeader);
  if (body > 0 && continues(rows[body]!)) return undefined;
  const fits = (bottom: number) => bottom <= stopAfter + 0.001;
  const measure = (index: number, detached?: ReadonlyMap<string, number>) =>
    measureRowHeight(
      rows[index]!,
      structure.columnWidthsPt,
      0,
      0,
      index === 0 ? firstRowContentDeps(structure, rows[0]!, deps) : deps,
      structure.cellSpacingPt,
      detached ? { detachedSpanHeightPtByCellId: detached } : undefined
    );
  const withoutHeads: (number | undefined)[] = [];
  let least = 0;
  for (let index = 0; index < rows.length; index += 1) {
    const heads = mergeHeadsAt(rows, index);
    const height = measure(index, heads);
    withoutHeads.push(heads ? undefined : height);
    least += height;
    if (!fits(least)) return Infinity;
  }
  let overflows = false;
  const heights = measureKeptMergeRows(
    structure,
    rows,
    0,
    rows.length - 1,
    0,
    deps,
    (index) => withoutHeads[index] ?? measure(index),
    (bottom) => !(overflows = !fits(bottom))
  );
  if (overflows) return Infinity;
  if (!heights) return undefined;
  return heights.reduce((sum, height) => sum + height, 0) + closingCellSpacingPt(structure);
}
