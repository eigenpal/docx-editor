// Table structure ops (`w:tbl`, CT_Tbl; `w:tr`, CT_Row; `w:tc`, CT_Tc), dispatched out of
// `tree-op-apply.ts`. Each op kind reaches exactly one apply function; the op is already valid.

import type { EditOptions } from '../package/ooxml-edit.ts';
import type { OoxmlPart } from '../package/ooxml-tree.ts';
import { applyJoinIntoTable } from './tree-op-join-into-table.ts';
import { applyPasteTableRows } from './tree-op-paste-table-rows.ts';
import { applyTableAuthoring } from './tree-op-table-batch.ts';
import { applyTableProperties } from './tree-op-table-authoring.ts';
import { applyMoveTable } from './tree-op-move-table.ts';
import { applyMoveTableColumns, applyMoveTableRows } from './tree-op-move-table-rows.ts';
import { applyMoveTableRowsOut } from './tree-op-move-table-rows-out.ts';
import { applyTableRowOp, applyTableColumnOp, applyTableCellPropertyOp } from './tree-op-tables.ts';
import { applyTableResizeOp } from './tree-op-table-resize.ts';
import { applyMergeTableCells } from './tree-op-table-merge.ts';
import { applyShiftTableCells } from './tree-op-table-shift.ts';
import { applySplitTableCell } from './tree-op-table-split.ts';
import { addressesMergedColumns, applyMergedColumnOp } from './tree-op-table-merged-columns.ts';
import type { TreeDocOp, TreeOpResult } from './tree-op-types.ts';

const TABLE_STRUCTURE_KINDS = [
  'authorTable',
  'setTableProperties',
  'insertTableRow',
  'deleteTableRow',
  'insertTableColumn',
  'deleteTableColumn',
  'mergeTableCells',
  'shiftTableCells',
  'splitTableCell',
  'setTableColumnWidths',
  'setTableRightEdgeWidth',
  'setTableRowHeight',
  'setTableCellBorders',
  'setTableCellFill',
  'setTableCellVerticalAlignment',
  'moveTable',
  'moveTableRows',
  'moveTableRowsOut',
  'moveTableColumns',
  'joinIntoTable',
  'pasteTableRows',
] as const;
const TABLE_STRUCTURE_KIND_SET: ReadonlySet<string> = new Set(TABLE_STRUCTURE_KINDS);

/** An op that `applyTableStructureOp` applies. */
export type TableStructureOp = Extract<TreeDocOp, { op: (typeof TABLE_STRUCTURE_KINDS)[number] }>;

/** Whether `applyTableStructureOp` applies `op`. */
export function isTableStructureOp(op: TreeDocOp): op is TableStructureOp {
  return TABLE_STRUCTURE_KIND_SET.has(op.op);
}

/** The result of a table structure op. */
export function applyTableStructureOp(
  part: OoxmlPart,
  op: TableStructureOp,
  options?: EditOptions
): TreeOpResult {
  if (op.op === 'authorTable') return applyTableAuthoring(part, op);
  if (op.op === 'setTableProperties') return applyTableProperties(part, op, options);
  if (op.op === 'insertTableRow' || op.op === 'deleteTableRow')
    return applyTableRowOp(part, op, options);
  if (op.op === 'insertTableColumn' || op.op === 'deleteTableColumn') {
    if (addressesMergedColumns(part, op)) return applyMergedColumnOp(part, op, options);
    return applyTableColumnOp(part, op, options);
  }
  if (op.op === 'mergeTableCells') return applyMergeTableCells(part, op, options);
  if (op.op === 'shiftTableCells') return applyShiftTableCells(part, op, options);
  if (op.op === 'splitTableCell') return applySplitTableCell(part, op, options);
  if (
    op.op === 'setTableColumnWidths' ||
    op.op === 'setTableRightEdgeWidth' ||
    op.op === 'setTableRowHeight'
  ) {
    return applyTableResizeOp(part, op, options);
  }
  if (
    op.op === 'setTableCellBorders' ||
    op.op === 'setTableCellFill' ||
    op.op === 'setTableCellVerticalAlignment'
  ) {
    return applyTableCellPropertyOp(part, op, options);
  }
  if (op.op === 'moveTable') return applyMoveTable(part, op, options);
  if (op.op === 'moveTableRows') return applyMoveTableRows(part, op, options);
  if (op.op === 'moveTableRowsOut') return applyMoveTableRowsOut(part, op, options);
  if (op.op === 'moveTableColumns') return applyMoveTableColumns(part, op, options);
  if (op.op === 'joinIntoTable') return applyJoinIntoTable(part, op.paragraphId, options);
  return applyPasteTableRows(part, op, options);
}
