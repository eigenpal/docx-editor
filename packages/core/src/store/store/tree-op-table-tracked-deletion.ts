// Deletion of a whole table as a suggestion.
//
// A table has no deletion mark of its own: `CT_Tbl` and `CT_TblPr` (ECMA-376 Part 1 §17.4.37,
// §17.4.59) hold no `w:del`. The suggestion marks each of its rows deleted (`w:trPr/w:del`,
// §17.13.5.12), and the table goes when the last of those deletions is accepted. A table that is
// only the author's own proposal goes at once, because deleting it takes the suggestion back.

import type { OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { isRowPendingDeletion } from './tree-op-table-column-marks.ts';
import { isOwnPendingTableInsertion } from './tree-op-table-pending-insertion.ts';
import { readEditableTableTopology, type EditableTableTopology } from './tree-op-table-topology.ts';
import type { TreeDocOp, TreeOpRejection } from './tree-op-types.ts';

export type TrackedTableDeletion =
  | { readonly ok: true; readonly ops: readonly TreeDocOp[] }
  | { readonly ok: false; readonly reason: TreeOpRejection };

function holdsRow(node: OoxmlNode): boolean {
  const stack = [node];
  while (stack.length) {
    const next = stack.pop()!;
    if (next.kind === 'textValue') continue;
    if (next.kind === 'tableRow') return true;
    for (const child of next.children) stack.push(child);
  }
  return false;
}

/**
 * The ops that suggest the deletion of `tableId`. Each row deletion still needs the attribution of
 * the author. A row whose deletion is already pending keeps the mark that it has, so a table with
 * every row marked needs no op.
 */
export function planTrackedTableDeletion(
  part: OoxmlPart,
  tableId: string,
  author: string
): TrackedTableDeletion {
  const read = readEditableTableTopology(part.root, tableId);
  if (!read.ok) {
    const { reason } = read;
    return { ok: false, reason: reason === 'duplicate-node-id' ? 'unknown-table' : reason };
  }
  if (isOwnPendingTableInsertion(part.root, tableId, author))
    return { ok: true, ops: [{ op: 'deleteBlock', blockId: tableId }] };
  const { table, rows } = read.topology;
  // A row inside a row-level wrapper cannot be named, and a table that keeps it is not deleted.
  if (table.children.some((child) => child.kind !== 'tableRow' && holdsRow(child)))
    return { ok: false, reason: 'row-hides-cell' };
  const ops = rows.flatMap(({ row }): TreeDocOp[] =>
    isRowPendingDeletion(row) ? [] : [{ op: 'deleteTableRow', tableId, rowId: row.id }]
  );
  return { ok: true, ops };
}

/**
 * The rows of `rowIds` that a suggested deletion still has to mark, or all of them when each is
 * marked already, which the store refuses with its reason.
 */
export function rowsLeftToMark(
  rows: EditableTableTopology['rows'],
  rowIds: readonly string[]
): readonly string[] {
  const marked = new Set(
    rows.filter(({ row }) => isRowPendingDeletion(row)).map(({ row }) => row.id)
  );
  const left = rowIds.filter((id) => !marked.has(id));
  return left.length > 0 ? left : rowIds;
}
