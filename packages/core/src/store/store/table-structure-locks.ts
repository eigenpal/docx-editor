// Which content-control locks refuse a row or a column insert or delete.
//
// A row or a column operation changes only the rows or cells it names, so only the controls in
// them answer it. A control in another row or column does not, and a table that holds a locked
// control can still grow and shrink around it:
//
// - A row or column insert creates new sibling rows or cells (copying only safe `trPr`, `tcPr`,
//   and paragraph/run formatting) and never edits or removes any content control inside the
//   table's existing cells. Only locks on a control enclosing the table or row refuse it, through
//   the op's reach.
// - A row delete removes the row. A control locked with any `w:lock` value in that row refuses
//   it.
// - A column delete removes the cells of that grid column that span it alone. A control that
//   cannot be removed (`sdtLocked`, `sdtContentLocked`) in one of those cells refuses it. A
//   `contentLocked` control goes with its cell, because that lock allows the removal of the
//   whole control.
// - A row or column delete that would destroy a control bound to a custom XML part refuses as
//   `bound`, as any edit that drops a bound control the caller did not name.
// - A suggested cell format also records the cells beside the ones it names. A cell-level control
//   (§17.5.2.32) whose content is locked or bound would keep that record from being decided, so
//   it refuses the format.
//
// `lock` (Locking Setting), ECMA-376 Part 1 §17.5.2.23, `CT_Lock`; `ST_Lock`, §17.18.49.
// `tr` (Table Row), §17.4.78; `tc` (Table Cell), §17.4.65; `gridSpan`, §17.4.17; `gridBefore`,
// §17.4.15. Locks on a control AROUND the table are asked by the op's reach, as for any edit.

import {
  contentControlPropertiesOf,
  contentControlsIn,
  lockForbidsEdit,
  lockForbidsRemoval,
  resolveContentControlLock,
} from '../package/content-control-nodes.ts';
import { findNode, parentNodeOf } from '../package/ooxml-edit.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { isTableWrapper } from './revision-table-children.ts';
import { isBoundContentControl } from './tree-op-nodes.ts';
import { wmlAttributeValue, wmlChildNamed } from './tree-op-table-shared.ts';
import { insideOwnInsertion } from './tree-op-tracked-properties.ts';
import type { TreeDocOp, TreeOpRejection } from './tree-op-types.ts';

type TableStructureOp = Extract<
  TreeDocOp,
  { op: 'insertTableRow' | 'deleteTableRow' | 'insertTableColumn' | 'deleteTableColumn' }
>;

/** Whether `op` inserts or deletes a table row or column. */
export function isTableStructureOp(op: TreeDocOp): op is TableStructureOp {
  return (
    op.op === 'insertTableRow' ||
    op.op === 'deleteTableRow' ||
    op.op === 'insertTableColumn' ||
    op.op === 'deleteTableColumn'
  );
}

const lockOf = (control: OoxmlNode) =>
  resolveContentControlLock([contentControlPropertiesOf(control).lock]);

/** Whether a control in `node` carries any `w:lock` value. */
const holdsLockedControl = (node: OoxmlNode): boolean =>
  contentControlsIn(node).some((entry) => lockOf(entry.node) !== 'unlocked');

/** Whether a control in `node` cannot be removed. */
const holdsIrremovableControl = (node: OoxmlNode): boolean =>
  contentControlsIn(node).some((entry) => lockForbidsRemoval(lockOf(entry.node)));

const elementChildren = (node: OoxmlNode): OoxmlElement[] =>
  node.kind === 'textValue'
    ? []
    : (node.children.filter((child) => child.kind !== 'textValue') as OoxmlElement[]);

const wml = wmlChildNamed;

/** A positive integer `w:val` of `property` under `container`, or `fallback`. */
function intValue(container: OoxmlElement | undefined, property: string, fallback: number): number {
  const element = container ? wml(container, property) : undefined;
  const raw = element ? wmlAttributeValue(element, 'val') : undefined;
  const value = raw === undefined ? NaN : Number.parseInt(raw, 10);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/** The cells of `table` that span grid column `columnIndex` alone: a delete removes them. */
function cellsOnlyInColumn(table: OoxmlElement, columnIndex: number): OoxmlElement[] {
  const cells: OoxmlElement[] = [];
  for (const row of elementChildren(table)) {
    if (row.kind !== 'tableRow') continue;
    let column = intValue(wml(row, 'trPr'), 'gridBefore', 0);
    for (const cell of elementChildren(row)) {
      if (cell.kind !== 'tableCell') continue;
      const span = intValue(wml(cell, 'tcPr'), 'gridSpan', 1);
      if (column === columnIndex && span === 1) cells.push(cell);
      column += span;
      if (column > columnIndex) break;
    }
  }
  return cells;
}

/** The index of grid column `gridColumnId` in `table`, or -1. */
function gridColumnIndex(table: OoxmlElement, gridColumnId: string): number {
  const grid = wml(table, 'tblGrid');
  return grid ? elementChildren(grid).findIndex((column) => column.id === gridColumnId) : -1;
}

/**
 * The refusal a row or column insert or delete meets from a content-control lock inside the
 * table, or null. Unknown targets are left to the op's own validation.
 */
export function tableStructureLockRefusal(
  part: OoxmlPart,
  op: TableStructureOp
): TreeOpRejection | null {
  if (op.op === 'insertTableRow' || op.op === 'insertTableColumn') return null;
  const table = findNode(part, op.tableId);
  if (!table || table.kind !== 'table') return null;
  if (op.op === 'deleteTableRow') {
    const row = findNode(part, op.rowId);
    return row && holdsLockedControl(row) ? 'locked' : null;
  }
  const index = gridColumnIndex(table, op.gridColumnId);
  if (index === -1) return null;
  return cellsOnlyInColumn(table, index).some(holdsIrremovableControl) ? 'locked' : null;
}

/** Whether a control in `node` is bound to a custom XML part (`w:dataBinding`, §17.5.2.6). */
const holdsBoundControl = (node: OoxmlNode): boolean =>
  contentControlsIn(node).some((entry) => contentControlPropertiesOf(entry.node).dataBinding);

/**
 * The refusal a row or column delete meets because it would destroy a control bound to a
 * custom XML part that the op does not name, or null. Inserts change no bound content.
 */
export function tableStructureBindingRefusal(
  part: OoxmlPart,
  op: TableStructureOp
): TreeOpRejection | null {
  if (op.op === 'deleteTableRow') {
    const row = findNode(part, op.rowId);
    return row && holdsBoundControl(row) ? 'bound' : null;
  }
  if (op.op !== 'deleteTableColumn') return null;
  const table = findNode(part, op.tableId);
  if (!table || table.kind !== 'table') return null;
  const index = gridColumnIndex(table, op.gridColumnId);
  if (index === -1) return null;
  return cellsOnlyInColumn(table, index).some(holdsBoundControl) ? 'bound' : null;
}

/** The refusal of a control around some of `node`'s cells to a format record on them, or null. */
function wrappedCellRefusal(node: OoxmlElement): TreeOpRejection | null {
  for (const child of elementChildren(node)) {
    if (!isTableWrapper(child)) continue;
    if (child.kind === 'contentControl') {
      if (lockForbidsEdit(lockOf(child))) return 'locked';
      if (isBoundContentControl(child)) return 'bound';
    }
    const refusal = wrappedCellRefusal(child);
    if (refusal) return refusal;
  }
  return null;
}

/**
 * The refusal that `author`'s suggested cell format meets from a cell-level control in a row that
 * it records (`cellsWithFormatRecords`), or null.
 */
export function cellFormatRecordRefusal(
  part: OoxmlPart,
  op: TreeDocOp,
  author: string
): TreeOpRejection | null {
  if (
    op.op !== 'setTableCellFill' &&
    op.op !== 'setTableCellBorders' &&
    op.op !== 'setTableCellVerticalAlignment'
  )
    return null;
  if (!Array.isArray(op.cellIds)) return null;
  const asked = new Set<string>();
  for (const cellId of op.cellIds) {
    const row = parentNodeOf(part, cellId);
    if (row?.kind !== 'tableRow' || asked.has(row.id)) continue;
    asked.add(row.id);
    const refusal = wrappedCellRefusal(row);
    if (refusal && !insideOwnInsertion(part, cellId, author)) return refusal;
  }
  return null;
}
