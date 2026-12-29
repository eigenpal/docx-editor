// The keep and repeat rules one body row of a paginated table answers while it is placed.
//
// Split out of `table-flow-pagination.ts`, which decides where rows go. The answers read the
// paginator's live state through getters: the cursor, the row's measured height, its open
// merge, and how far it has split.

import { verticalTextKeepsRowWhole } from './table-cell-text-direction.ts';
import { cellContentInsets } from './table-cell-geometry.ts';
import { probeBodyRowStart, probeRowFragmentProgress } from './table-row-progress-probe.ts';
import { ruleRoomPt } from './table-exact-terminal-border.ts';
import { rowMinimumFits, type RowBreak } from './table-row-minimum-fit.ts';
import {
  prepareRepeatedHeaderBorderPlan,
  type RepeatedHeaderBorderPlan,
} from './repeated-header-border-metrics.ts';
import type { CellPlaceCursor, TableFlowDeps } from './semantic-table-layout.ts';
import type { SemanticTableRow, SemanticTableStructure } from './semantic-table.ts';
import type { RowVMergeLayoutOptions } from './table-vmerge-heights.ts';
import { tableBordersCollapse } from './table-cell-spacing.ts';

/**
 * Whether a row places no merge across a later row: it heads no merge that covers later rows
 * and no merge from an earlier row runs through it. A merge's surplus on its last row
 * (`heightFloorPt`) does not count. Such a row is whole on its own, so a `w:trPr/w:cantSplit`
 * (ECMA-376 Part 1 §17.4.6) row taller than any page keeps whole like a row without a merge
 * (`w:vMerge`, §17.4.84), and its overflow is clipped at the page.
 */
export function closesItsMerges(options: RowVMergeLayoutOptions | undefined): boolean {
  if (!options) return true;
  return !options.coveredFromAbove && !(options.detachedSpanHeightPtByCellId?.size ?? 0);
}

export interface TableRowRuleInput {
  readonly structure: SemanticTableStructure;
  readonly row: SemanticTableRow;
  readonly headerRows: readonly SemanticTableRow[];
  readonly headerGroupHeight: number;
  readonly deps: TableFlowDeps;
  /** `w:cantSplit`, or a header row that keeps whole (`whole-rows`). */
  readonly cantSplit: boolean;
  /** `repeatKeepsWholeRow` applies (before mode 15). */
  readonly repeatKeepsWholeRow: boolean;
  readonly left: () => number;
  readonly top: () => number;
  readonly bottom: () => number;
  /** The whole band of a fresh page below any band the fragment opened under. */
  readonly freshBand: () => number;
  /** The top of the band the fragment opened under, or 0. */
  readonly bandTop: () => number;
  /**
   * The top of the column. Not 0 for columns that share their page with the section above
   * (w:type continuous, CT_SectType, ECMA-376 Part 1 §17.6.22).
   */
  readonly columnTop: () => number;
  readonly naturalHeight: () => number;
  readonly baselineBodyHeight: () => number;
  readonly vMerge: () => RowVMergeLayoutOptions | undefined;
  readonly isContinuation: () => boolean;
  readonly cursors: () => readonly CellPlaceCursor[];
  /** `headerRowsKeepWithBody` applies (mode 15 and later). */
  readonly laterLayout: boolean;
  /** The deps the row places with where it stands. */
  readonly rowDeps: () => TableFlowDeps;
}

export interface TableRowRules {
  /** A page can hold the whole row. */
  pageHoldsRow(): boolean;
  /** The row moves whole to a page that can hold it when it does not fit below `top`. */
  keepsWholeAt(top: number): boolean;
  /** Repeated header rows stay above the row, which runs past the margin below them. */
  overflowsBelowRepeat(top?: number): boolean;
  /** The row can start below `top`. */
  progressesAt(top: number): boolean;
  /** Repeated header rows stay above a row whose start does not fit below them. */
  startMissesBelowRepeat(top: number): boolean;
  /** The repeated-header border plan for this row, when one applies. */
  prepareRepeat(): RepeatedHeaderBorderPlan | null | undefined;
  /** Repeated header rows may open a page whose body starts at `bodyTop`. */
  admitsRepeatedHeaders(bodyTop: number, clearingFloat?: boolean): boolean;
  /**
   * Where the row goes when it fits a page whole but not below `top` with `closingEdge` under
   * it, and it may not split here: it keeps whole, has an exact height, or cannot start every
   * cell. `repeat` is the height of the header rows a column repeats above it.
   */
  wholeRowBreak(closingEdge: number, repeat: number): RowBreak;
  /** Can the first part be placed whole without losing its closing border? */
  fitsUnsplit(remaining: number, closingEdge: number, pinned: boolean): boolean;
}

export function tableRowRules(input: TableRowRuleInput): TableRowRules {
  const { structure, row, deps } = input;
  // `w:cantSplit` keeps a row whole only when a page can hold it. The full band counts,
  // because a note reserve yields to a kept row. A wrapping float still reduces that band.
  // A taller row starts on a fresh page and then splits like an ordinary row.
  const pageHoldsRow = (): boolean => input.naturalHeight() <= input.freshBand() + 0.001;
  // `btLr` text takes its line length from the whole row, so such a row also moves whole to
  // a page that can hold it when its authored minimum does not fit the room below `top`
  // (`verticalTextKeepsRowWhole`).
  const keepsWholeAt = (top: number): boolean =>
    input.cantSplit ||
    verticalTextKeepsRowWhole(
      row,
      input.bottom() - top,
      (cell) =>
        deps.cellContentInsets?.get(cell.id) ??
        cellContentInsets(cell, tableBordersCollapse(structure)),
      deps.cellMinimumContentInsets
    );
  // The column holds the row and the cell spacing around it below `repeat` points of repeated
  // header rows. If a column that opens below the page top does not, the row moves on, and a
  // repeat there would stand alone.
  const columnStart = (): number => Math.max(input.columnTop(), input.bandTop());
  const columnHoldsRow = (repeat = 0): boolean =>
    input.columnTop() <= 0.001
      ? pageHoldsRow()
      : repeat + input.naturalHeight() + 2 * structure.cellSpacingPt <=
        input.freshBand() + input.bandTop() - columnStart() + 0.001;
  // Before mode 15, repeated header rows stay above a row that cannot split, fits the
  // column, and does not fit below them. The row then stays whole there and runs past the
  // margin.
  const overflowsBelowRepeat = (top = input.top()): boolean =>
    input.repeatKeepsWholeRow &&
    columnHoldsRow() &&
    (row.height.rule === 'exact' || keepsWholeAt(top));
  // Before mode 15 a minimum height does not count here (`rowMinimumFits` below), nor does the
  // one of a nested row (`w:trHeight`, §17.4.80): the row would run past the margin for it.
  const progressesAt = (top: number): boolean =>
    probeBodyRowStart(
      structure,
      row,
      input.left(),
      top,
      input.bottom(),
      input.isContinuation(),
      input.repeatKeepsWholeRow ? { ...deps, nestedMinimumYields: true } : deps,
      input.cursors()
    );
  // Before mode 15, repeated header rows also stay above a row that can split when the first
  // line of a cell, or the first row of a nested table that opens one, does not fit below them.
  // The row then stays whole there, past the margin or the page edge. A continued row keeps
  // the repeat the same way when its next line or nested row does not fit, and its rest
  // stays on that page. In a column that opens below the page top, the start must fit without
  // the repeat, or the row moves on. Cells ignore widow control in these modes
  // (`tableParagraphWidowControl`).
  const startMissesBelowRepeat = (top: number): boolean =>
    input.repeatKeepsWholeRow &&
    input.naturalHeight() > input.bottom() - top + 0.001 &&
    input.vMerge() === undefined &&
    row.height.rule !== 'exact' &&
    !keepsWholeAt(top) &&
    !progressesAt(top) &&
    (input.isContinuation() || input.columnTop() <= 0.001 || progressesAt(input.columnTop()));
  // A plan refuses a body row that does not fit below the repeat. A row that overflows
  // there instead takes the ordinary repeat path.
  const prepareRepeat = (): RepeatedHeaderBorderPlan | null | undefined => {
    if (input.isContinuation()) return undefined;
    const plan = prepareRepeatedHeaderBorderPlan(
      structure,
      input.headerRows,
      row,
      input.left(),
      input.top(),
      input.bottom(),
      input.headerGroupHeight,
      input.baselineBodyHeight(),
      deps
    );
    const below = input.top() + input.headerGroupHeight;
    return plan === null && (overflowsBelowRepeat() || startMissesBelowRepeat(below))
      ? undefined
      : plan;
  };
  /**
   * Repeating headers is admissible only when this exact row state can progress below them.
   * Explicitly atomic rows must fit whole; auto/atLeast and continued rows use the same bounded
   * placer as the commit path, but behind a side-effect-free probe. The callback receives the
   * real post-header top after any column advance.
   */
  const admitsRepeatedHeaders = (bodyTop: number, clearingFloat = false): boolean => {
    const remaining = input.bottom() - bodyTop;
    if (remaining <= 0.001) return false;
    const continued = input.isContinuation();
    // Clearance first offers the row the float-free band. Only the optional repeat
    // must leave the authored minimum intact within that fresh band.
    if (
      !continued &&
      !clearingFloat &&
      input.laterLayout &&
      !rowMinimumFits(row, input.rowDeps(), structure.cellSpacingPt, input.freshBand(), remaining)
    )
      return false;
    // The unsplit commit path consumes a complete row regardless of `fitted`: an empty row's
    // authored box is structural progress even though it places no text. Mirror that path before
    // asking the bounded probe, whose `fitted` flag deliberately means content progress.
    if (!continued && input.naturalHeight() <= remaining + 0.001) return true;
    if (
      !continued &&
      (row.height.rule === 'exact' || (!clearingFloat && keepsWholeAt(bodyTop) && pageHoldsRow()))
    ) {
      // Before mode 15 the repeat stays, and the row runs past the margin below it.
      return !clearingFloat && overflowsBelowRepeat(bodyTop);
    }
    // The header is optional: the probe asks whether the paragraph can honor its widow rule
    // below it. If not, omit the repeat and offer the full page.
    return progressesAt(bodyTop) || (!clearingFloat && startMissesBelowRepeat(bodyTop));
  };
  const wholeRowBreak = (closingEdge: number, repeat: number): RowBreak => {
    const top = input.top();
    const bottom = input.bottom();
    const height = input.naturalHeight();
    if (
      height > bottom + 0.001 ||
      top + height + closingEdge + ruleRoomPt(row, deps, input.rowDeps) <= bottom + 0.001
    )
      return 'none';
    const exact = row.height.rule === 'exact';
    if (
      (exact || keepsWholeAt(columnStart() + repeat)) &&
      pageHoldsRow() &&
      !columnHoldsRow(repeat)
    )
      return 'page';
    return top > input.bandTop() &&
      (exact ||
        keepsWholeAt(top) ||
        !probeRowFragmentProgress(
          row,
          structure.columnWidthsPt,
          input.left(),
          top,
          bottom - closingEdge,
          false,
          0,
          input.rowDeps(),
          input.cursors(),
          structure.cellSpacingPt,
          { requireEveryCell: true }
        ))
      ? 'column'
      : 'none';
  };
  // A splittable row can fit without its bottom rule and still need a cut.
  // The cut reserves its own inside rule (w:insideH, CT_Border, ECMA-376 Part 1
  // §17.4.22). The outer rule (w:bottom, CT_Border, §17.4.4) is only a fit test.
  // Exact rows and kept rows already had their move decision (w:trHeight,
  // CT_Height, §17.4.80, w:cantSplit, CT_OnOff, §17.4.6). Preserve the opening
  // placement on a fresh page, where another move cannot recover space.
  const fitsUnsplit = (remaining: number, closingEdge: number, pinned: boolean): boolean => {
    if (input.isContinuation()) return false;
    const height = input.naturalHeight();
    if (height > remaining + 0.001) return false;
    if (height + closingEdge <= remaining + 0.001) return true;
    return (
      pinned ||
      row.height.rule === 'exact' ||
      input.cantSplit ||
      input.vMerge() !== undefined ||
      input.top() <= input.bandTop() ||
      input.rowDeps().rowAtPageStart === true
    );
  };
  return {
    fitsUnsplit,
    wholeRowBreak,
    admitsRepeatedHeaders,
    pageHoldsRow,
    keepsWholeAt,
    overflowsBelowRepeat,
    progressesAt,
    startMissesBelowRepeat,
    prepareRepeat,
  };
}
