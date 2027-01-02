// Pure table-command planner — sole source for Editor.can and Editor.exec.
//
// Resolves caret or rectangular cell selection to canonical ids, builds complete
// TreeDocOps, validates without mutation, and declares post-edit selection policy.
// Execution adopts the committed store caret; planning never calls applyTreeOp.

import type {
  ColorValue,
  EditorCommand,
  TableColumnDividerResizeTarget,
  TableRightEdgeResizeTarget,
} from '@docx-editor.dev/core/contracts/editor';
import type { DocumentThemeColorEntry } from '../binding/document-theme.ts';
import type { OoxmlPart } from '../store/package/ooxml-tree.ts';
import { validateTreeOp } from '../store/store/tree-ops.ts';
import {
  readEditableTableTopology,
  readTableContentTopology,
  type EditableTableTopology,
} from '../store/store/tree-op-table-topology.ts';
import { canDeleteDirectRows } from '../store/store/table-row-removal.ts';
import { rowsLeftToMark } from '../store/store/tree-op-table-tracked-deletion.ts';
import { cellsFitGrid, rowGrid, tableHidesRows } from '../store/store/tree-op-table-vmerge.ts';
import { deletingColumnsEmptiesRow } from '../store/store/tree-op-table-tracked-columns.ts';
import {
  asSuggested,
  cellStructureOp,
  outerColumnOfSelection,
  outerRowOfSelection,
} from './table-cell-structure-plan.ts';
import {
  MAX_TABLE_BORDER_SIZE_EIGHTHS,
  MIN_TABLE_BORDER_SIZE_EIGHTHS,
} from '../store/store/table-constraints.ts';
import { tableAnchorAt } from '../layout/semantic-cell-selection.ts';
import { tableHeaderRowIds } from '../layout/table-caret-context.ts';
import {
  caretAfterDeletedRows,
  caretAfterDeletedColumns,
  splitCaretOverride,
} from './table-deletion-caret.ts';
import type { CellSelection } from '../layout/semantic-cell-selection.ts';
import type { SemanticLayout } from '../layout/semantic-records.ts';
import type { SemanticSelection } from '../layout/semantic-interaction.ts';
import type {
  TableColumnOccurrenceTarget,
  TableRowOccurrenceTarget,
} from '../layout/table-interaction-targets.ts';
import { lowerColorValueForBorder, lowerColorValueForFill } from './color-value-lower.ts';
import type {
  TableBorderEdgeTarget,
  TableBorderSpecInput,
  TreeDocColorValue,
  TreeDocOp,
} from '../store/store/tree-op-types.ts';
import { TABLE_BORDER_STYLES } from '../store/table-border-style.ts';
import { planSelectTableRegion } from './table-select-plan.ts';
import { moveCellsOfRange, planMoveColumn, planMoveRow } from './table-move-plan.ts';
import {
  tableCommandShapeRefusal,
  validateColumnOccurrenceTarget,
  validateRowOccurrenceTarget,
} from './table-command-shape.ts';
import {
  mapStoreRejection,
  refusal,
  TABLE_CARET_REASON,
  type TableCommandRefusal,
  WRAPPED_TABLE_REASON,
} from './table-command-refusal.ts';
import { isVisualRtlTable, visualBorderTarget } from './table-visual-rtl.ts';
import { planDeleteCells } from './table-delete-cells-plan.ts';
import { hasRowDeletionCarets, planTableDeletion } from './table-delete-plan.ts';
import { planToggleHeaderRow } from './table-header-rows.ts';

export { TABLE_LOCKED_REASON } from './table-command-refusal.ts';

let plannerCallCount = 0;

/** Reset the planner invocation counter (tests only). */
export function resetTableCommandPlannerCallCount(): void {
  plannerCallCount = 0;
}

/** Return how many times `planTableCommand` has run since the last reset (tests only). */
export function tableCommandPlannerCallCount(): number {
  return plannerCallCount;
}

export interface TableCommandPlannerInput {
  readonly command: EditorCommand;
  readonly part: OoxmlPart;
  readonly layout: SemanticLayout;
  /**
   * The PACKAGE revision, never a story's own.
   *
   * Explicit targets carry `sourceRevision` copied from `layout.revision`, which layout
   * stamps from `session.packageRevision()`, and the staleness checks below compare the
   * two. A body-store revision here reads as permanently stale the moment a header/footer
   * or notes edit moves the package revision without moving the body's: every explicit
   * target is then refused as stale and the command mutates nothing.
   */
  readonly storeRevision: number;
  readonly selection: SemanticSelection;
  readonly cellSelection: CellSelection | null;
  readonly themeColors: readonly DocumentThemeColorEntry[];
  readonly editable: boolean;
  readonly viewing: boolean;
  /** The author while suggesting, whose own proposed table takes tracked merge and split. */
  readonly suggestingAuthor?: string;
}

export type TableCommandSelectionPolicy =
  | { readonly kind: 'preserveSelection' }
  | {
      readonly kind: 'adoptCommittedCaret';
      /** A paragraph that survives the edit, preferred to the caret the ops publish. */
      readonly caretParagraphId?: string;
      /** A vertical merge can expose this cell only after the rows change. */
      readonly exposedCell?: { readonly tableId: string; readonly cellId: string };
      /** A refused commit keeps the selected cells, as for a cut (`SurfaceCommitOptions`). */
      readonly refusalKeepsCells?: boolean;
    }
  | { readonly kind: 'selectCells'; readonly cells: CellSelection };

export type TableCommandPlan =
  | {
      readonly ok: true;
      readonly ops: readonly TreeDocOp[];
      readonly selection: TableCommandSelectionPolicy;
    }
  | TableCommandRefusal;

interface ResolvedAnchor {
  readonly tableId: string;
  readonly rowId: string;
  readonly cellId: string;
  readonly cellIds: readonly string[];
  readonly gridColumnIndex: number;
  /** The anchor cell's authored grid column: layout indexes only the columns cells reach. */
  readonly gridColumnId?: string;
  readonly isHeaderRepeat: boolean;
}

const TABLE_COMMANDS = new Set([
  'insertRow',
  'deleteRow',
  'insertColumn',
  'deleteColumn',
  'moveRow',
  'moveColumn',
  'deleteTable',
  'deleteCells',
  'setCellFill',
  'setTableCellVerticalAlignment',
  'setTableBorders',
  'commitTableColumnDividerResize',
  'commitTableRightEdgeResize',
  'mergeCells',
  'splitCell',
  'toggleHeaderRow',
  'selectTableRegion',
  'setTableProperties',
]);

export function isTableEditorCommand(command: EditorCommand): boolean {
  return TABLE_COMMANDS.has(command.type);
}

function validateTableCommandShape(command: EditorCommand): TableCommandPlan | null {
  const reason = tableCommandShapeRefusal(command);
  return reason === null ? null : refusal('invalidArgs', reason);
}

function rowOccurrenceTargetOf(command: EditorCommand): TableRowOccurrenceTarget | null {
  if (!('target' in command) || command.target === undefined) return null;
  return validateRowOccurrenceTarget(command.target) ? command.target : null;
}

function columnOccurrenceTargetOf(command: EditorCommand): TableColumnOccurrenceTarget | null {
  if (!('target' in command) || command.target === undefined) return null;
  return validateColumnOccurrenceTarget(command.target) ? command.target : null;
}

/**
 * The rows a cell RECTANGLE covers, in table order.
 *
 * A rectangle is a set of cells, and Delete Rows read only the row of its first one — so
 * dragging across two rows and deleting removed one of them and reported success. Answers a
 * single-element list for an ordinary caret, which is the same command with a smaller set.
 */
function rowIdsOfSelection(
  part: OoxmlPart,
  anchor: ResolvedAnchor,
  suggestingAuthor: string | undefined
): { readonly rowIds: readonly string[]; readonly wholeTable: boolean } | TableCommandRefusal {
  const topo = readTableContentTopology(part.root, anchor.tableId);
  if (!topo.ok) return mapStoreRejection('row-hides-cell');
  const selected = new Set(anchor.cellIds);
  const rowIds = topo.topology.rows
    .filter((entry) => entry.cells.some((cell) => selected.has(cell.id)))
    .map((entry) => entry.row.id);
  if (
    topo.wrapped === 'rows' &&
    (suggestingAuthor !== undefined || !canDeleteDirectRows(part, topo.topology, rowIds))
  )
    return refusal('unsupported', WRAPPED_TABLE_REASON);
  if (rowIds.length === 0) return { rowIds: [anchor.rowId], wholeTable: false };
  // A table has to keep one row (`CT_Tbl`), and an untracked `deleteTableRow` says so by
  // refusing the last one — a refusal that takes the whole transaction, so selecting every row
  // and pressing Delete Rows would delete NOTHING. Deleting every row must delete the table.
  const { rows } = topo.topology;
  if (rowIds.length === rows.length && tableHidesRows(topo.topology.table))
    return mapStoreRejection('row-hides-cell');
  const wholeTable = rowIds.length === rows.length;
  const targets = suggestingAuthor ? rowsLeftToMark(rows, rowIds) : rowIds;
  if (
    !wholeTable &&
    targets.length &&
    !hasRowDeletionCarets(rows, targets, anchor.cellId, topo.wrapped === 'rows', suggestingAuthor)
  )
    return refusal('unsupported', TABLE_CARET_REASON);
  return { rowIds: targets, wholeTable };
}

/** The grid columns a cell rectangle covers, by id, left to right. */
function gridColumnIdsOfSelection(
  part: OoxmlPart,
  anchor: ResolvedAnchor
): { readonly gridColumnIds: readonly string[]; readonly wholeTable: boolean } | 'wrapped' | null {
  const topo = readTableContentTopology(part.root, anchor.tableId);
  if (!topo.ok || !topo.topology.grid) return null;
  if (topo.wrapped) return 'wrapped';
  const selected = new Set(anchor.cellIds);
  const columns = new Set<string>();
  // The same grid slots include omitted columns and spans in both lookup directions.
  for (const { row, cells } of topo.topology.rows) {
    const { slots } = rowGrid(row);
    for (const [index, cell] of cells.entries()) {
      if (!selected.has(cell.id)) continue;
      const slot = slots[index];
      if (!slot || slot.span <= 0) return null;
      for (let step = 0; step < slot.span; step++) {
        const column = topo.topology.gridColumns[slot.startCol + step];
        if (column) columns.add(column.id);
      }
    }
  }
  // The last column is refused for the reason the last row is, and would veto the whole
  // transaction with it. Deleting every column must delete the table.
  const wholeTable = columns.size > 0 && columns.size === topo.topology.gridColumns.length;
  if (wholeTable && !cellsFitGrid(topo.topology)) return null;
  const gridColumnIds =
    columns.size > 1
      ? topo.topology.gridColumns
          .filter((column) => columns.has(column.id))
          .map((column) => column.id)
      : [...columns];
  return { gridColumnIds, wholeTable };
}

function gridColumnIdAt(part: OoxmlPart, tableId: string, columnIndex: number): string | null {
  const topo = readEditableTableTopology(part.root, tableId);
  if (!topo.ok || !topo.topology.grid) return null;
  const col = topo.topology.gridColumns[columnIndex];
  return col?.id ?? null;
}

function resolveAnchor(input: TableCommandPlannerInput): ResolvedAnchor | null {
  const anchor = tableAnchorAt(input.layout, input.selection.head.paragraphId, input.cellSelection);
  if (!anchor) return null;
  return {
    tableId: anchor.tableId,
    rowId: anchor.rowId,
    cellId: anchor.cellId,
    cellIds: [...anchor.cellIds],
    gridColumnIndex: anchor.gridColumnIndex,
    ...(anchor.gridColumnId ? { gridColumnId: anchor.gridColumnId } : {}),
    isHeaderRepeat: anchor.isHeaderRepeat,
  };
}

function anchorForGridColumn(
  topology: EditableTableTopology,
  tableId: string,
  gridColumnId: string
): ResolvedAnchor | null {
  const colIndex = topology.gridColumns.findIndex((column) => column.id === gridColumnId);
  if (colIndex === -1) return null;
  for (const { row, cells } of topology.rows) {
    const { slots } = rowGrid(row);
    for (const [index, cell] of cells.entries()) {
      const slot = slots[index]!;
      if (colIndex >= slot.startCol && colIndex < slot.startCol + slot.span) {
        return {
          tableId,
          rowId: row.id,
          cellId: cell.id,
          cellIds: [cell.id],
          gridColumnIndex: colIndex,
          isHeaderRepeat: false,
        };
      }
    }
  }
  return null;
}

function resolveExplicitRowAnchor(
  input: TableCommandPlannerInput,
  target: TableRowOccurrenceTarget
): ResolvedAnchor | null {
  if (target.sourceRevision !== input.storeRevision) return null;
  if (target.isHeaderRepeat) return null;
  const topo = readTableContentTopology(input.part.root, target.tableId);
  if (!topo.ok) return null;
  const rowIndex = topo.topology.rows.findIndex((entry) => entry.row.id === target.rowId);
  if (rowIndex === -1) return null;
  const row = topo.topology.rows[rowIndex]!;
  const cell = row.cells[0];
  if (!cell) return null;
  return {
    tableId: target.tableId,
    rowId: target.rowId,
    cellId: cell.id,
    cellIds: [cell.id],
    gridColumnIndex: 0,
    isHeaderRepeat: false,
  };
}

function resolveExplicitColumnAnchor(
  input: TableCommandPlannerInput,
  target: TableColumnOccurrenceTarget
): ResolvedAnchor | null {
  if (target.sourceRevision !== input.storeRevision) return null;
  if (target.isHeaderRepeat) return null;
  const topo = readTableContentTopology(input.part.root, target.tableId);
  if (!topo.ok) return null;
  return anchorForGridColumn(topo.topology, target.tableId, target.gridColumnId);
}

function validateOps(part: OoxmlPart, ops: readonly TreeDocOp[]): TableCommandPlan | null {
  for (const op of ops) {
    const rejection = validateTreeOp(part, op);
    if (
      rejection === 'unknown-row' &&
      (op.op === 'insertTableRow' || op.op === 'setTableRowHeight')
    ) {
      // A visible row inside w:customXml or w:sdt is not a direct insertion
      // point. Keep the stale-target reason for a row that really did disappear.
      const read = readTableContentTopology(part.root, op.tableId);
      if (
        read.ok &&
        read.wrapped === 'rows' &&
        read.topology.rows.some(({ row }) => row.id === op.rowId)
      ) {
        return refusal('unsupported', WRAPPED_TABLE_REASON);
      }
    }
    if (
      rejection === 'row-hides-cell' &&
      (op.op === 'insertTableColumn' || op.op === 'deleteTableColumn')
    ) {
      const read = readTableContentTopology(part.root, op.tableId);
      if (read.ok && read.wrapped) return refusal('unsupported', WRAPPED_TABLE_REASON);
    }
    if (rejection) return mapStoreRejection(rejection);
  }
  return null;
}

function planValidated(
  part: OoxmlPart,
  ops: readonly TreeDocOp[],
  selection: TableCommandSelectionPolicy
): TableCommandPlan {
  const invalid = validateOps(part, ops);
  if (invalid) return invalid;
  return { ok: true, ops, selection };
}

/** The plan for ops whose tracked form can refuse what the direct one allows. */
function planSuggested(
  input: TableCommandPlannerInput,
  ops: readonly TreeDocOp[],
  selection: TableCommandSelectionPolicy = { kind: 'adoptCommittedCaret' }
): TableCommandPlan {
  const { part, suggestingAuthor } = input;
  const tracked = ops.map((op) => asSuggested(part, op, suggestingAuthor));
  return validateOps(part, tracked) ?? { ok: true, ops, selection };
}

function lowerBorderSpec(
  spec: { style: string; size: number; color: ColorValue },
  themeColors: readonly DocumentThemeColorEntry[]
): { ok: true; spec: TableBorderSpecInput } | { ok: false; reason: string } {
  if (!(TABLE_BORDER_STYLES as readonly string[]).includes(spec.style)) {
    return { ok: false, reason: 'border style is not allowlisted' };
  }
  if (!Number.isInteger(spec.size) || spec.size < MIN_TABLE_BORDER_SIZE_EIGHTHS) {
    return { ok: false, reason: 'border size is out of range' };
  }
  if (spec.size > MAX_TABLE_BORDER_SIZE_EIGHTHS) {
    return { ok: false, reason: 'border size is out of range' };
  }
  const color = lowerColorValueForBorder(spec.color, themeColors);
  if (!color.ok) return { ok: false, reason: color.reason };
  return {
    ok: true,
    spec: {
      style: spec.style as TableBorderSpecInput['style'],
      size: spec.size,
      color: color.color,
    },
  };
}

function revalidateExplicitStoreTarget(
  input: Pick<TableCommandPlannerInput, 'part' | 'storeRevision'>,
  tableId: string,
  layoutSourceRevision: number
): TableCommandPlan | null {
  if (layoutSourceRevision !== input.storeRevision) {
    return refusal('invalidArgs', 'the table target is stale');
  }
  const topo = readEditableTableTopology(input.part.root, tableId);
  if (!topo.ok) return refusal('invalidArgs', 'the table target is no longer valid');
  return null;
}

function refuseRepeatedOccurrence(
  target: { readonly isHeaderRepeat: boolean } | null
): TableCommandPlan | null {
  if (target?.isHeaderRepeat) {
    return refusal('unsupported', 'repeated header rows cannot be edited');
  }
  return null;
}

function planResizeDivider(
  input: TableCommandPlannerInput,
  target: TableColumnDividerResizeTarget,
  leftWidthTwips: number,
  rightWidthTwips: number,
  layoutWidthsTwips: readonly number[] | undefined
): TableCommandPlan {
  const stale = revalidateExplicitStoreTarget(input, target.tableId, target.sourceRevision);
  if (stale) return stale;
  if (target.isHeaderRepeat) {
    return refusal('unsupported', 'repeated header rows cannot be edited');
  }
  if (!Number.isInteger(leftWidthTwips) || !Number.isInteger(rightWidthTwips)) {
    return refusal('invalidArgs', 'column widths must be whole twips');
  }
  const topo = readEditableTableTopology(input.part.root, target.tableId);
  if (!topo.ok) {
    const reason = topo.reason === 'duplicate-node-id' ? 'unknown-table' : topo.reason;
    return mapStoreRejection(reason);
  }
  const left = topo.topology.gridColumns.find((c) => c.id === target.leftGridColumnId);
  const right = topo.topology.gridColumns.find((c) => c.id === target.rightGridColumnId);
  if (!left || !right) return refusal('invalidArgs', 'the table target is no longer valid');
  const leftIndex = topo.topology.gridColumns.indexOf(left);
  const rightIndex = topo.topology.gridColumns.indexOf(right);
  if (Math.abs(rightIndex - leftIndex) !== 1) {
    return refusal('invalidArgs', 'the column divider target is not adjacent');
  }
  const op: TreeDocOp = {
    op: 'setTableColumnWidths',
    tableId: target.tableId,
    // Pointer targets use visual left/right; the store operates in document order.
    leftGridColumnId: leftIndex < rightIndex ? target.leftGridColumnId : target.rightGridColumnId,
    rightGridColumnId: leftIndex < rightIndex ? target.rightGridColumnId : target.leftGridColumnId,
    leftWidthTwips: leftIndex < rightIndex ? leftWidthTwips : rightWidthTwips,
    rightWidthTwips: leftIndex < rightIndex ? rightWidthTwips : leftWidthTwips,
    ...(layoutWidthsTwips ? { layoutWidthsTwips } : {}),
  };
  return planValidated(input.part, [op], { kind: 'preserveSelection' });
}

function planResizeRightEdge(
  input: TableCommandPlannerInput,
  target: TableRightEdgeResizeTarget,
  columnWidthTwips: number,
  tableWidthTwips: number,
  layoutWidthsTwips: readonly number[] | undefined
): TableCommandPlan {
  const stale = revalidateExplicitStoreTarget(input, target.tableId, target.sourceRevision);
  if (stale) return stale;
  if (target.isHeaderRepeat) {
    return refusal('unsupported', 'repeated header rows cannot be edited');
  }
  if (!Number.isInteger(columnWidthTwips) || !Number.isInteger(tableWidthTwips)) {
    return refusal('invalidArgs', 'column widths must be whole twips');
  }
  const topo = readEditableTableTopology(input.part.root, target.tableId);
  if (!topo.ok) {
    const reason = topo.reason === 'duplicate-node-id' ? 'unknown-table' : topo.reason;
    return mapStoreRejection(reason);
  }
  const last = topo.topology.gridColumns[topo.topology.gridColumns.length - 1];
  if (!last || last.id !== target.gridColumnId) {
    return refusal('invalidArgs', 'the resize target is not the table right edge');
  }
  const op: TreeDocOp = {
    op: 'setTableRightEdgeWidth',
    tableId: target.tableId,
    gridColumnId: target.gridColumnId,
    columnWidthTwips,
    tableWidthTwips,
    ...(layoutWidthsTwips ? { layoutWidthsTwips } : {}),
  };
  return planValidated(input.part, [op], { kind: 'preserveSelection' });
}

/** Plan a pointer-driven row-height resize without widening the public command surface. */
export function planTableRowHeightResize(
  input: Omit<TableCommandPlannerInput, 'command'>,
  target: TableRowOccurrenceTarget,
  heightTwips: number
): TableCommandPlan {
  if (input.viewing || !input.editable) {
    return refusal('locked', 'the document is open for viewing');
  }
  const stale = revalidateExplicitStoreTarget(input, target.tableId, target.sourceRevision);
  if (stale) return stale;
  if (target.isHeaderRepeat) {
    return refusal('unsupported', 'repeated header rows cannot be edited');
  }
  if (!Number.isInteger(heightTwips) || heightTwips < 20 || heightTwips > 31_680) {
    return refusal('invalidArgs', 'row height is outside the supported range');
  }
  const op: TreeDocOp = {
    op: 'setTableRowHeight',
    tableId: target.tableId,
    rowId: target.rowId,
    heightTwips,
  };
  return planValidated(input.part, [op], { kind: 'preserveSelection' });
}

export function planTableCommand(input: TableCommandPlannerInput): TableCommandPlan {
  plannerCallCount += 1;
  const { command, part, viewing, editable } = input;
  if (command.type === 'selectTableRegion') return planSelectTableRegion(input, command);

  if (viewing || !editable) {
    return refusal('locked', 'the document is open for viewing');
  }
  if (command.type === 'deleteCells')
    return planDeleteCells(input, resolveAnchor(input), planValidated);

  switch (command.type) {
    case 'setTableProperties':
      return refusal(
        'unsupported',
        `command '${command.type}' is not supported by the tree editor`
      );
    default:
      break;
  }

  const shapeError = validateTableCommandShape(command);
  if (shapeError) return shapeError;

  const rowTarget = rowOccurrenceTargetOf(command);
  const columnTarget = columnOccurrenceTargetOf(command);
  const repeatedRefusal = refuseRepeatedOccurrence(rowTarget ?? columnTarget);
  if (repeatedRefusal) return repeatedRefusal;

  if (rowTarget) {
    const stale = revalidateExplicitStoreTarget(input, rowTarget.tableId, rowTarget.sourceRevision);
    if (stale) return stale;
  }
  if (columnTarget) {
    const stale = revalidateExplicitStoreTarget(
      input,
      columnTarget.tableId,
      columnTarget.sourceRevision
    );
    if (stale) return stale;
  }

  const anchor =
    rowTarget !== null
      ? resolveExplicitRowAnchor(input, rowTarget)
      : columnTarget !== null
        ? resolveExplicitColumnAnchor(input, columnTarget)
        : resolveAnchor(input);

  if (
    command.type !== 'commitTableColumnDividerResize' &&
    command.type !== 'commitTableRightEdgeResize' &&
    !anchor
  ) {
    if (rowTarget || columnTarget) {
      return refusal('invalidArgs', 'the table target is no longer valid');
    }
    return refusal('unsupported', 'the selection is not inside a table');
  }

  if (anchor?.isHeaderRepeat) {
    return refusal('unsupported', 'repeated header rows cannot be edited');
  }

  switch (command.type) {
    case 'mergeCells':
    case 'splitCell': {
      if (!anchor) return refusal('unsupported', 'the selection is not inside a table');
      const planned = cellStructureOp(command, anchor, input.cellSelection !== null);
      if (!planned.ok) return refusal(planned.code, planned.reason);
      if (command.type === 'splitCell') {
        const caretParagraphId = splitCaretOverride(
          part,
          input.layout,
          anchor.tableId,
          anchor.cellId
        );
        if (caretParagraphId === null) return refusal('unsupported', TABLE_CARET_REASON);
        if (caretParagraphId)
          return planSuggested(input, [planned.op], {
            kind: 'adoptCommittedCaret',
            caretParagraphId,
          });
      }
      return planSuggested(input, [planned.op]);
    }
    case 'toggleHeaderRow': {
      if (!anchor) return refusal('unsupported', 'the selection is not inside a table');
      const planned = planToggleHeaderRow(part, input.layout, anchor);
      if (!planned.ok) {
        return 'rejection' in planned
          ? mapStoreRejection(planned.rejection)
          : refusal('unsupported', planned.reason);
      }
      return planValidated(part, [planned.op], { kind: 'preserveSelection' });
    }
    case 'insertRow': {
      if (!anchor) return refusal('unsupported', 'the selection is not inside a table');
      // Beside the selection's outer row: below a cell merged down several rows is below its
      // last row, not inside the merge. An explicit occurrence target keeps its row.
      const outer = rowTarget ? anchor.rowId : outerRowOfSelection(part, anchor, command.where);
      if (!outer && anchor.cellIds.length > 1) return mapStoreRejection('row-hides-cell');
      const rowId = outer ?? anchor.rowId;
      const op: TreeDocOp = {
        op: 'insertTableRow',
        tableId: anchor.tableId,
        rowId,
        where: command.where,
      };
      return planValidated(part, [op], { kind: 'adoptCommittedCaret' });
    }
    case 'deleteRow': {
      if (!anchor) return refusal('unsupported', 'the selection is not inside a table');
      // EVERY row the selection covers. One op named the anchor's row alone, so a rectangle
      // spanning two rows lost one of them and the command still answered `ok: true`.
      const selectedRows = rowIdsOfSelection(part, anchor, input.suggestingAuthor);
      if ('ok' in selectedRows) return selectedRows;
      const { rowIds, wholeTable } = selectedRows;
      if (wholeTable)
        return planTableDeletion(part, input.layout, anchor.tableId, input.suggestingAuthor);
      const ops = rowIds.map((rowId): TreeDocOp => ({
        op: 'deleteTableRow',
        tableId: anchor.tableId,
        rowId,
        ...(rowId === anchor.rowId ? { referenceCellId: anchor.cellId } : {}),
      }));
      const caret = caretAfterDeletedRows(
        part,
        input.layout,
        anchor,
        rowIds,
        !!input.suggestingAuthor
      );
      if (!caret) return refusal('unsupported', TABLE_CARET_REASON);
      return planSuggested(input, ops, { kind: 'adoptCommittedCaret', ...caret });
    }
    case 'insertColumn': {
      if (!anchor) return refusal('unsupported', 'the selection is not inside a table');
      const tableId = columnTarget?.tableId ?? anchor.tableId;
      const where = isVisualRtlTable(input.layout, tableId)
        ? command.where === 'left'
          ? 'right'
          : 'left'
        : command.where;
      // Beside the selection's outer column on that side: right of a merged cell is right of
      // the last column it spans, not inside it.
      const gridColumnId =
        columnTarget?.gridColumnId ??
        outerColumnOfSelection(part, anchor, where) ??
        anchor.gridColumnId ??
        gridColumnIdAt(part, tableId, anchor.gridColumnIndex);
      const op: TreeDocOp = gridColumnId
        ? {
            op: 'insertTableColumn',
            tableId,
            where,
            gridColumnId,
          }
        : {
            op: 'insertTableColumn',
            tableId,
            where,
            referenceCellId: anchor.cellId,
          };
      return planSuggested(input, [op]);
    }
    case 'deleteColumn': {
      if (!anchor) return refusal('unsupported', 'the selection is not inside a table');
      const tableId = columnTarget?.tableId ?? anchor.tableId;
      const gridColumnId =
        columnTarget?.gridColumnId ??
        anchor.gridColumnId ??
        gridColumnIdAt(part, tableId, anchor.gridColumnIndex);
      if (!gridColumnId) {
        return refusal('invalidArgs', 'the table has no grid column to delete');
      }
      // Every column the rectangle covers, for the reason Delete Rows states above. An
      // explicit occurrence target names one column on purpose and keeps it.
      const selectedColumns =
        columnTarget?.gridColumnId === undefined
          ? gridColumnIdsOfSelection(part, anchor)
          : { gridColumnIds: [gridColumnId], wholeTable: false };
      if (selectedColumns === 'wrapped') return refusal('unsupported', WRAPPED_TABLE_REASON);
      if (!selectedColumns) return mapStoreRejection('row-hides-cell');
      if (selectedColumns.wholeTable)
        return planTableDeletion(part, input.layout, tableId, input.suggestingAuthor);
      const ids =
        selectedColumns.gridColumnIds.length > 0 ? selectedColumns.gridColumnIds : [gridColumnId];
      const ops: TreeDocOp[] = ids.map((id) => ({
        op: 'deleteTableColumn',
        tableId,
        gridColumnId: id,
      }));
      // Each op is checked against the table as it is, so what they leave together is checked here.
      if (input.suggestingAuthor && deletingColumnsEmptiesRow(part, tableId, ids))
        return mapStoreRejection('block-required');
      const plan = planSuggested(input, ops);
      if (!plan.ok) return plan;
      const read = readEditableTableTopology(part.root, tableId);
      if (!read.ok) return mapStoreRejection('tree-invariant');
      const caretParagraphId = caretAfterDeletedColumns(
        part,
        input.layout,
        read.topology,
        ids,
        !!input.suggestingAuthor
      );
      if (caretParagraphId === null) return refusal('unsupported', TABLE_CARET_REASON);
      return caretParagraphId
        ? { ...plan, selection: { kind: 'adoptCommittedCaret', caretParagraphId } }
        : plan;
    }
    case 'moveRow':
    case 'moveColumn': {
      if (!anchor) return refusal('unsupported', 'the selection is not inside a table');
      const moveInput = {
        part,
        visualRtl: isVisualRtlTable(input.layout, anchor.tableId),
        headerRowIds: (tableId: string) => tableHeaderRowIds(input.layout, tableId),
        ...(input.suggestingAuthor ? { suggestingAuthor: input.suggestingAuthor } : {}),
      };
      // A text range across cells moves every row or column it covers, as a cell selection.
      const moveAnchor = input.cellSelection
        ? anchor
        : {
            tableId: anchor.tableId,
            cellIds: moveCellsOfRange(
              input.layout,
              input.selection,
              anchor.tableId,
              anchor.cellIds
            ),
          };
      const planned =
        command.type === 'moveRow'
          ? planMoveRow(moveInput, moveAnchor, command.direction, rowTarget?.rowId)
          : planMoveColumn(moveInput, moveAnchor, command.direction, columnTarget?.gridColumnId);
      // The rows keep their ids, so the caret and a cell selection stay on the moved cells.
      return planned.ok
        ? { ok: true, ops: planned.ops, selection: { kind: 'preserveSelection' } }
        : refusal(planned.code, planned.reason);
    }
    case 'deleteTable': {
      if (!anchor) return refusal('unsupported', 'the selection is not inside a table');
      return planTableDeletion(part, input.layout, anchor.tableId, input.suggestingAuthor);
    }
    case 'setCellFill': {
      if (!anchor) return refusal('unsupported', 'the selection is not inside a table');
      let storeColor: TreeDocColorValue | null;
      if (command.color === null) {
        storeColor = null;
      } else {
        const lowered = lowerColorValueForFill(command.color, input.themeColors);
        if (!lowered.ok) return refusal('invalidArgs', lowered.reason);
        storeColor = lowered.color;
      }
      const op: TreeDocOp = {
        op: 'setTableCellFill',
        tableId: anchor.tableId,
        cellIds: anchor.cellIds,
        color: storeColor,
      };
      return planValidated(part, [op], { kind: 'preserveSelection' });
    }
    case 'setTableCellVerticalAlignment': {
      if (!anchor) return refusal('unsupported', 'the selection is not inside a table');
      const op: TreeDocOp = {
        op: 'setTableCellVerticalAlignment',
        tableId: anchor.tableId,
        cellIds: anchor.cellIds,
        alignment: command.alignment,
      };
      return planValidated(part, [op], { kind: 'preserveSelection' });
    }
    case 'setTableBorders': {
      if (!anchor) return refusal('unsupported', 'the selection is not inside a table');
      if (command.scope === 'none') {
        const op: TreeDocOp = {
          op: 'setTableCellBorders',
          tableId: anchor.tableId,
          cellIds: anchor.cellIds,
          scope: 'none',
          target: visualBorderTarget(
            command.target as TableBorderEdgeTarget,
            isVisualRtlTable(input.layout, anchor.tableId)
          ),
        };
        return planValidated(part, [op], { kind: 'preserveSelection' });
      }
      const lowered = lowerBorderSpec(command.spec, input.themeColors);
      if (!lowered.ok) return refusal('invalidArgs', lowered.reason);
      const op: TreeDocOp = {
        op: 'setTableCellBorders',
        tableId: anchor.tableId,
        cellIds: anchor.cellIds,
        scope: visualBorderTarget(command.scope, isVisualRtlTable(input.layout, anchor.tableId)),
        spec: lowered.spec,
      };
      return planValidated(part, [op], { kind: 'preserveSelection' });
    }
    case 'commitTableColumnDividerResize':
      return planResizeDivider(
        input,
        command.target,
        command.leftWidthTwips,
        command.rightWidthTwips,
        command.layoutWidthsTwips
      );
    case 'commitTableRightEdgeResize':
      return planResizeRightEdge(
        input,
        command.target,
        command.columnWidthTwips,
        command.tableWidthTwips,
        command.layoutWidthsTwips
      );
    default:
      return refusal('unsupported', `command '${command.type}' is not a table command`);
  }
}

export function tableCommandCanSupport(command: EditorCommand): {
  supported: boolean;
  reason?: string;
} {
  if (!isTableEditorCommand(command)) {
    return { supported: false, reason: `command '${command.type}' is not a table command` };
  }
  switch (command.type) {
    case 'setTableProperties':
      return {
        supported: false,
        reason: `command '${command.type}' is not supported by the tree editor`,
      };
    default:
      return { supported: true };
  }
}
