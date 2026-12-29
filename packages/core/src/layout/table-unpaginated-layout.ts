import type { OoxmlElement } from '@docx-editor.dev/core/store';
import type { TableFragmentRecord, TableRowFragmentRecord } from './semantic-records.ts';
import type { SemanticTableRow, SemanticTableStructure } from './semantic-table.ts';
import { annotateTableFragmentGeometry } from './semantic-table-interaction.ts';
import { floatingTableCellDeps } from './floating-table-squares.ts';
import { stripAnchorSinksForProbe } from './table-probe-deps.ts';
import {
  createTableBorderOwnershipBudget,
  createTableVMergeResolveBudget,
  layoutRowFragment,
} from './semantic-table-layout.ts';
import type { CellContentInsets } from './table-cell-geometry.ts';
import { closingCellSpacingPt, sumCols } from './table-cell-spacing.ts';
import type { TableFlowDeps } from './table-flow-deps.ts';
import { firstRowContentDeps } from './table-fragment-content-insets.ts';
import { finalizeTableRows } from './table-fragment-finalize.ts';
import { mergedTableHeight } from './table-kept-merge-measure.ts';

/**
 * An unbroken w:tbl (CT_Tbl, ECMA-376 Part 1 §17.4.37) has the same bottom
 * before and after vertical alignment. A height query needs only the running
 * row bottoms. A page-break query also needs the final line positions.
 */
export function placeTableRows(
  structure: SemanticTableStructure,
  left: number,
  top: number,
  depth: number,
  deps: TableFlowDeps,
  purpose: 'height' | 'pagination' | 'paint',
  isHeaderRepeat: (row: SemanticTableRow) => boolean = () => false,
  stopAfter = Infinity,
  measureRest?: (index: number, top: number) => number | undefined
) {
  // This caller cannot roll back published anchors. Leave merged heads
  // unbounded here. Only emitNestedTable can withdraw a rejected plan.
  const rawRows: TableRowFragmentRecord[] = [];
  const occurrenceInsets = new Map<
    TableRowFragmentRecord,
    ReadonlyMap<string, CellContentInsets>
  >();
  let y = top;
  for (const [index, row] of structure.rows.entries()) {
    const end = measureRest?.(index, y);
    if (end !== undefined) {
      y = end;
      break;
    }
    const rowDeps = index === 0 ? firstRowContentDeps(structure, row, deps) : deps;
    const placed = layoutRowFragment(
      row,
      structure.columnWidthsPt,
      left,
      y,
      isHeaderRepeat(row),
      depth,
      rowDeps,
      structure.cellSpacingPt
    );
    y = placed.bottom;
    if (purpose === 'height') {
      if (y > stopAfter + 0.001) return { rows: rawRows, bottom: Infinity };
      continue;
    }
    rawRows.push(placed.record);
    if (rowDeps.cellContentInsets) occurrenceInsets.set(placed.record, rowDeps.cellContentInsets);
  }
  y += closingCellSpacingPt(structure);
  if (purpose === 'height') return { rows: rawRows, bottom: y };
  const rows = finalizeTableRows(
    rawRows,
    structure,
    rawRows.length === structure.rows.length
      ? structure.rows
      : structure.rows.slice(0, rawRows.length),
    deps.borderOwnershipBudget,
    deps.vMergeResolveBudget,
    undefined,
    undefined,
    undefined,
    occurrenceInsets,
    undefined,
    undefined,
    purpose
  );
  return { rows, bottom: y };
}

/** Measure on isolated inputs. A row past `stopAfter` proves overflow and returns Infinity. */
export function measureTableBottom(
  structure: SemanticTableStructure,
  left: number,
  top: number,
  deps: TableFlowDeps,
  stopAfter?: number
): number {
  return placeTableRows(structure, left, top, 0, deps, 'height', undefined, stopAfter).bottom;
}

/** Lay out every row of a structure (no pagination) and finalize merges/borders. */
export function layoutTableFragment(
  structure: SemanticTableStructure,
  left: number,
  top: number,
  fragmentIndex: number,
  tableId: string,
  depth: number,
  deps: TableFlowDeps,
  isHeaderRepeat: (row: SemanticTableRow) => boolean = () => false
): { readonly fragment: TableFragmentRecord; readonly bottom: number } {
  const { rows, bottom: y } = placeTableRows(
    structure,
    left,
    top,
    depth,
    deps,
    'paint',
    isHeaderRepeat
  );
  const width = sumCols(structure.columnWidthsPt, 0, structure.columnWidthsPt.length);
  const rowOrdinals = new Map<string, number>();
  return {
    fragment: annotateTableFragmentGeometry(
      {
        kind: 'table',
        id: `${tableId}#f${fragmentIndex}`,
        tableId,
        fragmentIndex,
        rows,
        box: { x: left, y: top, width, height: y - top },
      },
      structure.columnWidthsPt,
      depth,
      rowOrdinals
    ),
    bottom: y,
  };
}

/**
 * Height of a floating table (`w:tblpPr`, `CT_TblPPr`, ECMA-376 Part 1 §17.4.57) placed whole.
 * Vertical merges (`w:vMerge`, `CT_VMerge`, §17.4.84) share their text among their rows, as
 * that placement does. Where `mergedTableHeight` cannot answer, the first row of each merge
 * holds the whole text, so the height is an upper bound.
 */
export function probeTableHeight(
  table: OoxmlElement,
  structure: SemanticTableStructure,
  deps: TableFlowDeps,
  stopAfter?: number
): number {
  let line = 0;
  // Measured as placed: the cells skip the zones that placement skips.
  const cellDeps = floatingTableCellDeps(table, deps);
  const isolated = {
    onCellBreakKey: undefined,
    borderOwnershipBudget: createTableBorderOwnershipBudget(),
    vMergeResolveBudget: createTableVMergeResolveBudget(),
    nextLineId: () => `floating-table-probe-${line++}`,
  };
  return (
    mergedTableHeight(structure, { ...cellDeps, ...isolated }, stopAfter) ??
    measureTableBottom(
      structure,
      0,
      0,
      { ...stripAnchorSinksForProbe(cellDeps), ...isolated },
      stopAfter
    )
  );
}
