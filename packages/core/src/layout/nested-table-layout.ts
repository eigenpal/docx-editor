import { readOnlyBreakCache } from './paragraph-cache-peek.ts';
import { firstRowContentDeps } from './table-fragment-content-insets.ts';
import { autofitContextOf } from './table-autofit-widths.ts';
import type { CellContentInsets } from './table-cell-geometry.ts';
import type { OoxmlElement } from '@docx-editor.dev/core/store';
import { MAX_TABLE_NESTING, readTableStructure, tableOriginX } from './semantic-table.ts';
import { stripAnchorSinksForProbe } from './table-probe-deps.ts';
import { tableTerminalDeps } from './table-exact-terminal-border.ts';
import {
  layoutOnePassRow,
  layoutRowFragmentBounded,
  measureRowHeight,
  type CellPlaceCursor,
  type TableFlowDeps,
} from './semantic-table-layout.ts';
import {
  fixedHeadTextAbove,
  fixedMergeGrowth,
  fixedMergeHeads,
} from './table-vmerge-fixed-heads.ts';
import { vMergePlanFor } from './table-vmerge-plan.ts';
import { publishDeferredRowAnchors, type DeferredRowAnchor } from './table-anchor-republish.ts';
import {
  acceptVMergeSpansAt,
  admitVMergeSpansAt,
  soloHeadRow,
  type RowVMergeLayoutOptions,
  type VMergeRowHeights,
} from './table-vmerge-heights.ts';
import { finalizeTableRows, splitHead } from './table-fragment-finalize.ts';
import { annotateTableFragmentGeometry } from './semantic-table-interaction.ts';
import type { TableFragmentRecord, TableRowFragmentRecord } from './semantic-records.ts';
import type { SemanticTableRow, SemanticTableStructure } from './semantic-table.ts';
import { initialCellCursors, type NestedTableCursor } from './table-cell-cursor.ts';
import { fragmentClosingGapPt } from './table-cell-spacing.ts';
import { rowMinimumFits, rowMinimumOpeningPt } from './table-row-minimum-fit.ts';
import { hasCompatibilityRule } from './compatibility/compatibility-rules.ts';
import { readTableFloatPosition, tablePropertiesOf } from './table-float-properties.ts';

/** The structure of a table `depth` levels inside a cell flow `containerWidth` wide. */
export function nestedTableStructure(
  table: OoxmlElement,
  containerWidth: number,
  depth: number,
  deps: TableFlowDeps
): SemanticTableStructure | null {
  return readTableStructure(
    table,
    containerWidth,
    depth - (deps.tableNestingOffset ?? 0),
    deps.styleCascade,
    deps.displayMode,
    deps.revisionAuthorFilter,
    deps.compatibilityMode,
    autofitContextOf(deps),
    deps.textBoxStory === true && depth === (deps.tableNestingOffset ?? 0)
  );
}

/**
 * A nested table inside a cell. Ordinary rows continue at row boundaries, and a row that does
 * not fit the band splits inside its cells as a top-level row does. Rows with vertical merges
 * continue the same way, also between the rows of a merge whose text fits its head row; a
 * taller merge moves to the next page from its head, and splits there if that page cannot hold
 * it. Returns null for an empty table or past the nesting ceiling.
 *
 * A header row (`w:tblHeader`, `CT_OnOff`, ECMA-376 Part 1 §17.4.49) does not repeat here.
 * §17.4.49 repeats it on each page. Layout repeats it only for a table outside a cell. A leading
 * header row stays whole, as with `w:cantSplit` (`CT_OnOff`, §17.4.6): it moves to the next page
 * and splits only when that page cannot hold it. Before compatibility mode 15
 * (`w:compatSetting`, `CT_CompatSetting`, §17.15.3.4), the table breaks between header rows as
 * between other rows. From mode 15 on, the table moves when only some of its leading header rows
 * fit, or when no part of the row after them fits below them.
 *
 * An ordinary row with a minimum height (`w:trHeight`, `CT_Height`, §17.4.80, `ST_HeightRule`
 * `atLeast`, §17.18.37) starts below other content only where the minimum fits, as a top-level
 * row does (`table-row-minimum-fit.ts`). Otherwise it moves, and a fresh page can split it.
 * `nestedMinimumYields` in the deps turns this off. Before mode 15, the first row of a table that
 * opens its cell also starts where only its first line fits ({@link openingMinimumYields}).
 *
 * `freshBand`: nothing precedes the table on this page, so moving it gains no room.
 * `originX`: the grid left a cell float resolved (`cell-float-tables.ts`), in place of the
 * position the table's own alignment and indent give it in the cell.
 */
export function emitNestedTable(
  table: OoxmlElement,
  left: number,
  right: number,
  top: number,
  depth: number,
  deps: TableFlowDeps,
  maxBottom = Number.POSITIVE_INFINITY,
  continuation?: NestedTableCursor,
  freshBand = false,
  originX?: number
): {
  readonly fragment: TableFragmentRecord | null;
  readonly bottom: number;
  readonly remainder?: NestedTableCursor;
} | null {
  if (depth >= MAX_TABLE_NESTING) return null;
  const containerWidth = Math.max(1, right - left);
  const structure = nestedTableStructure(table, containerWidth, depth, deps);
  if (!structure || structure.rows.length === 0) return null;
  const startRowIndex = continuation?.nextRowIndex ?? 0;
  const fragmentIndex = continuation?.fragmentIndex ?? 0;
  const bounded = Number.isFinite(maxBottom);
  let probeLineId = 0;
  // Header and footer tables use the body rule. The same reader places
  // nested tables, which only reserve a closing grid border.
  const storyTable =
    deps.tableNestingOffset === 1 && depth === 1 && !Number.isFinite(maxBottom) && !continuation;
  const tableDeps = tableTerminalDeps(structure, deps, storyTable ? 'story' : 'cell');
  const probeDeps: TableFlowDeps = {
    ...stripAnchorSinksForProbe(tableDeps),
    cache: readOnlyBreakCache(tableDeps.cache),
    borderOwnershipBudget: undefined,
    vMergeResolveBudget: undefined,
    onCellBreakKey: undefined,
    nextLineId: () => `probe-nested-${probeLineId++}`,
  };
  const nestedDeferred: DeferredRowAnchor[] = [];
  const nestedFlowDeps: TableFlowDeps = {
    ...tableDeps,
    parentTableFixed: structure.layoutFixed ? true : undefined,
    publishAnchoredDrawings: undefined,
    collectAnchoredDrawings: undefined,
    anchorDeferOnly: true,
    // Only the split below knows whether a nested row opens a fresh band.
    rowAtPageStart: false,
    deferAnchoredDrawings: (pending) => {
      nestedDeferred.push(pending);
    },
  };
  // A nested table is placed inside its CELL's content box by the same rules a top-level one
  // is placed inside the text column.
  const tableLeft = originX ?? left + tableOriginX(structure, containerWidth);
  const rawRows: TableRowFragmentRecord[] = [];
  const sourceRows: SemanticTableRow[] = [];
  const occurrenceInsets = new Map<
    TableRowFragmentRecord,
    ReadonlyMap<string, CellContentInsets>
  >();
  let y = top;
  let nextRowIndex = startRowIndex;
  let rowCursors: readonly CellPlaceCursor[] | undefined;
  let rowTakesTextHeight = false;
  const vMergePlan = vMergePlanFor(
    structure,
    tableLeft,
    depth,
    nestedFlowDeps,
    undefined,
    (row) => row.id === structure.rows[startRowIndex]?.id
  );
  const fixedHeads = fixedMergeHeads(structure.rows);
  const mergeGrowth =
    fixedHeads && deps.measuringOnly && !bounded
      ? fixedMergeGrowth(fixedHeads, structure, tableLeft, depth)
      : null;
  const placedStructure = mergeGrowth?.structure ?? structure;
  for (let rowIndex = startRowIndex; rowIndex < structure.rows.length; rowIndex++) {
    let row = placedStructure.rows[rowIndex]!;
    const rowDeps =
      rowIndex === startRowIndex
        ? firstRowContentDeps(placedStructure, row, nestedFlowDeps)
        : nestedFlowDeps;
    const rowProbeDeps =
      rowIndex === startRowIndex ? firstRowContentDeps(placedStructure, row, probeDeps) : probeDeps;
    const continued = rowIndex === startRowIndex ? continuation?.rowCursors : undefined;
    // As in a top-level table, a merge is planned only when the band holds all of its rows
    // from its head. Otherwise its head sizes its own row and the table can break between
    // the rows of the merge. A continued row was not planned on its first page either.
    let vMerge = !bounded
      ? mergeGrowth
        ? mergeGrowth.optionsAt(rowIndex, y, rowDeps)
        : acceptVMergeSpansAt(vMergePlan, rowIndex, y)
      : continued
        ? undefined
        : admitVMergeSpansAt(vMergePlan, rowIndex, y, maxBottom);
    if (bounded) {
      const measure = (
        probe: SemanticTableRow,
        detached?: RowVMergeLayoutOptions,
        measureDeps = rowProbeDeps
      ): number =>
        measureRowHeight(
          probe,
          structure.columnWidthsPt,
          tableLeft,
          depth,
          measureDeps,
          structure.cellSpacingPt,
          detached,
          y
        );
      if (!continued && !vMerge)
        vMerge = fixedHeadTextAbove(
          structure.rows,
          rowIndex,
          vMergePlan?.spansAt(rowIndex) ?? [],
          y,
          maxBottom,
          measure,
          (below) => measure(below, undefined, probeDeps)
        );
      // A merge the band cannot hold breaks between its rows only when its text fits its
      // head row, or an exact head row and the rows below it. A taller text moves the merge to
      // the next page from its head. A row that an earlier merge covers keeps the split path, as
      // does a row that also heads an admitted merge, unless the row is exact and would hide the
      // text of the other merge.
      const gainsBand = rawRows.length > 0 || !freshBand;
      const fixedHead = fixedHeads?.has(rowIndex) === true;
      // Inside a merged cell a table that moves can be clipped whole, so there an exact row
      // moves only by the rule for other rows.
      const exact = row.height.rule === 'exact' && !(gainsBand && deps.nestedMinimumYields);
      const outgrows =
        !continued &&
        (!vMerge || (exact && !vMerge.coveredFromAbove)) &&
        (gainsBand || fixedHead) &&
        mergeOutgrowsHead(vMergePlan, row, rowIndex, measure, exact, vMerge);
      if (outgrows && gainsBand) break;
      // No page holds this merge, so its head sizes its own row. An exact row would hide the
      // text there. The row then takes the height of its text and splits like an ordinary row,
      // against `hRule="exact"` (§17.18.37), because the text has no other place to go.
      rowTakesTextHeight = continued ? continuation?.rowTakesTextHeight === true : outgrows;
      if (rowTakesTextHeight) row = { ...row, height: { rule: 'auto' } };
      if (outgrows && vMerge) {
        vMergePlan?.withdrawAt(rowIndex);
        vMerge = undefined;
      }
      const height = continued ? Number.POSITIVE_INFINITY : (vMerge?.heightFloorPt ?? measure(row));
      if (y + height > maxBottom + 0.001) {
        // `w:cantSplit` moves the row once; a band that cannot gain room splits it anyway.
        const gainsRoom = !continued && (rawRows.length > 0 || !freshBand);
        if (
          gainsRoom &&
          (row.cantSplit ||
            headingStaysWhole(structure.rows, rowIndex) ||
            (minimumMisses(row, rowDeps, structure.cellSpacingPt, maxBottom - y) &&
              !(
                rowIndex === 0 &&
                originX === undefined &&
                openingMinimumYields(table, row, rowDeps, structure.cellSpacingPt, maxBottom)
              )))
        )
          break;
        const deferredBefore = nestedDeferred.length;
        const placed = layoutRowFragmentBounded(
          row,
          structure.columnWidthsPt,
          tableLeft,
          y,
          maxBottom,
          false,
          continued !== undefined,
          depth,
          {
            ...rowDeps,
            rowAtPageStart: freshBand && rawRows.length === 0,
            // A deeper table opens the cells around it only from the first row, on its first page.
            ...(rowIndex > 0 || continued ? { nestedMinimumHolds: true as const } : {}),
          },
          continued ?? initialCellCursors(row),
          structure.cellSpacingPt,
          vMerge
        );
        if (!placed.fitted || placed.bottom > maxBottom + 0.001) {
          nestedDeferred.length = deferredBefore;
          break;
        }
        const hasMore = placed.remainder !== null;
        const record = hasMore ? splitHead(placed.record) : placed.record;
        rawRows.push(record);
        // A partial occurrence is its own source row, so finalize does not remeasure all of it.
        sourceRows.push(continued || hasMore ? { ...row } : row);
        if (rowDeps.cellContentInsets) occurrenceInsets.set(record, rowDeps.cellContentInsets);
        y = placed.bottom;
        if (hasMore) {
          nextRowIndex = rowIndex;
          rowCursors = placed.remainder!;
          break;
        }
        nextRowIndex = rowIndex + 1;
        continue;
      }
    }
    // Anchors this row defers are taken back if its placement is discarded, so a retry
    // cannot publish a drawing twice.
    const deferredBefore = nestedDeferred.length;
    const placed = layoutOnePassRow(
      row,
      structure,
      tableLeft,
      y,
      depth,
      rowDeps,
      false,
      vMerge,
      () => {
        nestedDeferred.length = deferredBefore;
        vMergePlan?.withdrawAt(rowIndex);
        return vMergePlan?.rowOptions(rowIndex);
      }
    );
    rawRows.push(placed.record);
    sourceRows.push(row);
    if (rowDeps.cellContentInsets) occurrenceInsets.set(placed.record, rowDeps.cellContentInsets);
    y = placed.bottom;
    nextRowIndex = rowIndex + 1;
  }
  if (rawRows.length === 0 || y > maxBottom + 0.001) return { fragment: null, bottom: top };
  // Below other content, the header rows stay together and move with the row after them. A fresh
  // band keeps the rows that fit, because moving them again gains no room.
  if (
    bounded &&
    !continuation &&
    !freshBand &&
    !rowCursors &&
    originX === undefined &&
    !deps.nestedMinimumYields &&
    hasCompatibilityRule(deps.compatibilityMode, 'headerRowsKeepWithBody') &&
    onlyHeadingPlaced(structure.rows, nextRowIndex) &&
    !isPositioned(table)
  )
    return { fragment: null, bottom: top };
  // At the table's end and at a break alike, as the page holds it.
  y += fragmentClosingGapPt(structure.cellSpacingPt, sourceRows.at(-1), maxBottom - y);
  const rows = finalizeTableRows(
    rawRows,
    structure,
    sourceRows,
    deps.borderOwnershipBudget,
    deps.vMergeResolveBudget,
    undefined,
    undefined,
    undefined,
    occurrenceInsets,
    undefined,
    tableDeps,
    storyTable ? 'paint' : 'cell'
  );
  for (const pending of nestedDeferred) {
    for (const row of rows) {
      const hostsParagraph = row.cells.some((cell) =>
        cell.blocks.some(
          (block) => block.kind === 'paragraph' && block.paragraphId === pending.paragraphId
        )
      );
      if (!hostsParagraph) continue;
      publishDeferredRowAnchors([pending], row.cells, row.box.y, row.box.height, deps);
      break;
    }
  }
  const width = structure.columnWidthsPt.reduce((sum, column) => sum + column, 0);
  const rowOrdinals = new Map(structure.rows.map((row, index) => [row.id, index]));
  return {
    ...(nextRowIndex < structure.rows.length
      ? {
          remainder: {
            nextRowIndex,
            fragmentIndex: fragmentIndex + 1,
            ...(rowCursors ? { rowCursors } : {}),
            ...(rowCursors && rowTakesTextHeight ? { rowTakesTextHeight } : {}),
          },
        }
      : {}),
    fragment: annotateTableFragmentGeometry(
      {
        kind: 'table',
        id: `${table.id}#f${fragmentIndex}`,
        tableId: table.id,
        fragmentIndex,
        rows,
        box: { x: tableLeft, y: top, width, height: y - top },
      },
      structure.columnWidthsPt,
      depth,
      rowOrdinals
    ),
    bottom: y,
  };
}

/**
 * Whether the row at `rowIndex` is a header row that does not split below other content. Only
 * header rows contiguous with the first row count (§17.4.49). A row that a merge covers from
 * above (`w:vMerge`, `CT_VMerge`, §17.4.84) keeps the split path: `withMergedHeaderRows` also
 * marks such body rows.
 */
function headingStaysWhole(rows: readonly SemanticTableRow[], rowIndex: number): boolean {
  if (rows[rowIndex]!.cells.some((cell) => cell.vMergeContinue)) return false;
  for (let index = rowIndex; index >= 0; index--) if (!rows[index]!.isHeader) return false;
  return true;
}

/**
 * Whether the `atLeast` minimum of an ordinary row does not fit `roomPt`. The content height
 * does not count. A row that a vertical merge starts in or covers (`w:vMerge`, `CT_VMerge`,
 * §17.4.84) keeps its merge rules.
 */
function minimumMisses(
  row: SemanticTableRow,
  deps: TableFlowDeps,
  cellSpacingPt: number,
  roomPt: number
): boolean {
  if (row.height.rule !== 'atLeast' || deps.nestedMinimumYields) return false;
  if (row.cells.some((cell) => cell.vMergeContinue || cell.headsVerticalMerge)) return false;
  return !rowMinimumFits(row, deps, cellSpacingPt, Number.POSITIVE_INFINITY, roomPt);
}

/**
 * Whether the first row of `table` starts here although its `atLeast` minimum does not fit
 * (`nestedOpeningRowYieldsMinimum`). Its first lines stay, its box ends at the page bottom, and
 * the next page takes the rest. If no line fits, the row still moves. A minimum that fills the
 * whole band up to `bandPt`, a positioned table (`w:tblpPr`, `CT_TblPPr`, §17.4.57), and a table
 * that does not open every cell around it keep the minimum.
 *
 * `bandPt`: the bottom of the band, measured from the top of the page content. It does not
 * deduct outer header rows that the next page repeats (`w:tblHeader`, `CT_OnOff`, §17.4.49).
 */
function openingMinimumYields(
  table: OoxmlElement,
  row: SemanticTableRow,
  deps: TableFlowDeps,
  cellSpacingPt: number,
  bandPt: number
): boolean {
  if (deps.nestedMinimumHolds) return false;
  if (!hasCompatibilityRule(deps.compatibilityMode, 'nestedOpeningRowYieldsMinimum')) return false;
  const minimum = rowMinimumOpeningPt(row, deps, cellSpacingPt, Number.POSITIVE_INFINITY);
  return minimum !== undefined && minimum < bandPt - 0.001 && !isPositioned(table);
}

const holdingDeps = new WeakMap<TableFlowDeps, TableFlowDeps>();

/**
 * `deps` for the nested table at `blockIndex` of a cell flow. A table below other blocks of the
 * cell keeps the minimum height of its first row in every mode. One stable copy per deps, so
 * readers that key on the deps identity keep their state.
 */
export function nestedOpeningDeps(deps: TableFlowDeps, blockIndex: number): TableFlowDeps {
  if (
    blockIndex === 0 ||
    deps.nestedMinimumHolds ||
    !hasCompatibilityRule(deps.compatibilityMode, 'nestedOpeningRowYieldsMinimum')
  )
    return deps;
  let known = holdingDeps.get(deps);
  if (!known) holdingDeps.set(deps, (known = { ...deps, nestedMinimumHolds: true }));
  return known;
}

/** Whether `table` carries `w:tblpPr`, also when the cell keeps it in flow. */
function isPositioned(table: OoxmlElement): boolean {
  return readTableFloatPosition(tablePropertiesOf(table)) !== undefined;
}

/**
 * Whether the first `placed` rows are all leading header rows (`w:tblHeader`, `CT_OnOff`,
 * §17.4.49), and a row after them did not fit. That row is another header row or the first row
 * below the header rows. A merge (`w:vMerge`, `CT_VMerge`, §17.4.84) in the placed rows or in
 * the next one keeps its own rules.
 */
function onlyHeadingPlaced(rows: readonly SemanticTableRow[], placed: number): boolean {
  if (placed >= rows.length) return false;
  for (let index = 0; index <= placed; index++) {
    if (index < placed && !rows[index]!.isHeader) return false;
    if (rows[index]!.cells.some((cell) => cell.vMergeContinue || cell.headsVerticalMerge))
      return false;
  }
  return true;
}

/**
 * Whether a merge headed at `rowIndex`, other than those `admitted` detaches, holds more text
 * than its head row shows. The row with its merged heads, at its content height, is taller
 * than both the row without them and the row's authored height. An exact row
 * (`ST_HeightRule`, §17.18.37) does not grow for its other cells either, so with `exact` each
 * merged cell counts against the authored height alone.
 */
function mergeOutgrowsHead(
  plan: VMergeRowHeights | null,
  row: SemanticTableRow,
  rowIndex: number,
  measure: (row: SemanticTableRow, detached?: RowVMergeLayoutOptions) => number,
  exact: boolean,
  admitted?: RowVMergeLayoutOptions
): boolean {
  const heads = new Map(plan?.spansAt(rowIndex).map((span) => [span.headCellId, 0]));
  for (const id of admitted?.detachedSpanHeightPtByCellId?.keys() ?? []) heads.delete(id);
  if (heads.size === 0) return false;
  const { height } = row;
  if (exact && height.rule === 'exact')
    return row.cells.some(
      (cell) => heads.has(cell.id) && measure(soloHeadRow(row, cell)) > height.valuePt + 0.001
    );
  const open: SemanticTableRow = { ...row, height: { rule: 'auto' } };
  const authored = height.rule === 'auto' ? 0 : height.valuePt;
  const own = Math.max(measure(open, { detachedSpanHeightPtByCellId: heads }), authored);
  return measure(open) > own + 0.001;
}
