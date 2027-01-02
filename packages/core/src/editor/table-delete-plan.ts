// Deletion of a whole table. In editing mode the table (`w:tbl`, `CT_Tbl`, ECMA-376 Part 1
// §17.4.37) goes. Suggesting marks each of its rows deleted instead (`w:trPr/w:del`, §17.13.5.12).

import type { OoxmlPart } from '../store/package/ooxml-tree.ts';
import { firstStoryParagraphId } from '../store/package/story-blocks.ts';
import { isOwnPendingRow } from '../store/store/tree-op-table-pending-insertion.ts';
import { planTrackedRowDeletion } from '../store/store/tree-op-table-tracked-rows.ts';
import {
  readTableContentTopology,
  type EditableTableTopology,
} from '../store/store/tree-op-table-topology.ts';
import { rowDeletionCaretCell } from '../store/store/tree-op-table-vmerge.ts';
import type { SemanticLayout } from '../layout/semantic-records.ts';
import { caretBesideTable } from './table-deletion-caret.ts';
import { planTrackedTableDeletion } from '../store/store/tree-op-table-tracked-deletion.ts';
import { validateTreeOp } from '../store/store/tree-ops.ts';
import { asSuggested } from './table-cell-structure-plan.ts';
import type { TableCommandPlan } from './table-command-plan.ts';
import {
  mapStoreRejection,
  refusal,
  SUGGESTING_WRAPPED_ROWS_DELETION,
  TABLE_CARET_REASON,
} from './table-command-refusal.ts';

// The editor removes rows from the top. Each operation needs a caret,
// even if the next one removes that cell. Only the anchor row names a
// reference cell. The API simulates its own operations in reverse order.
export function hasRowDeletionCarets(
  rows: EditableTableTopology['rows'],
  rowIds: readonly string[],
  referenceCellId: string | undefined,
  requireSurvivor: boolean,
  author: string | undefined
): boolean {
  const deleted = new Set<string>();
  let next = 0;
  let previous = -1;
  let lastTarget: string | undefined;
  for (const [index, entry] of rows.entries()) {
    if (entry.row.id !== rowIds[next]) {
      if (entry.cells.length) previous = index;
      continue;
    }
    deleted.add(entry.row.id);
    const target = rowDeletionCaretCell(
      rows,
      index,
      deleted,
      referenceCellId,
      !requireSurvivor,
      previous
    );
    if (!target) return false;
    if (target.id !== lastTarget && !firstStoryParagraphId(target)) return false;
    if (++next === rowIds.length) return true;
    // A proposed deletion keeps the row in place. Only withdrawing the
    // author's own insertion can physically remove it before the next step.
    if (
      author &&
      (!isOwnPendingRow(entry.row, author) ||
        planTrackedRowDeletion(rows, index, author, rows).kind !== 'remove')
    ) {
      deleted.delete(entry.row.id);
      if (entry.cells.length) previous = index;
    }
    lastTarget = target.id;
  }
  return false;
}

/**
 * The plan that deletes a table. The caret goes beside it in both modes, so text typed next is
 * not in a row that the reader proposed to delete.
 */
export function planTableDeletion(
  part: OoxmlPart,
  layout: SemanticLayout,
  tableId: string,
  suggestingAuthor: string | undefined
): TableCommandPlan {
  const planned = suggestingAuthor
    ? planTrackedTableDeletion(part, tableId, suggestingAuthor)
    : ({ ok: true, ops: [{ op: 'deleteBlock', blockId: tableId }] } as const);
  if (!planned.ok)
    return planned.reason === 'row-hides-cell'
      ? refusal('unsupported', SUGGESTING_WRAPPED_ROWS_DELETION)
      : mapStoreRejection(planned.reason);
  // Every row is already marked: there is nothing left to propose.
  if (planned.ops.length === 0) return mapStoreRejection('unsupported-revision');
  const rowIds: string[] = [];
  for (const op of planned.ops) {
    const rejection = validateTreeOp(part, asSuggested(part, op, suggestingAuthor));
    if (rejection) return mapStoreRejection(rejection);
    if (op.op === 'deleteTableRow') rowIds.push(op.rowId);
  }
  if (rowIds.length) {
    const read = readTableContentTopology(part.root, tableId);
    if (!read.ok) return mapStoreRejection('tree-invariant');
    if (!hasRowDeletionCarets(read.topology.rows, rowIds, undefined, false, suggestingAuthor))
      return refusal('unsupported', TABLE_CARET_REASON);
  }
  const caretParagraphId = caretBesideTable(part, layout, tableId, !suggestingAuthor);
  if (caretParagraphId === null) return refusal('unsupported', TABLE_CARET_REASON);
  return {
    ok: true,
    ops: planned.ops,
    selection: { kind: 'adoptCommittedCaret', ...(caretParagraphId ? { caretParagraphId } : {}) },
  };
}

/**
 * {@link planTableDeletion} for Backspace on a selected table. Null strikes the cell text instead:
 * suggesting cannot mark a row that holds a locked control, for example. A table that has every
 * row marked already keeps the refusal, so its text gets no second suggestion.
 * A missing caret is also a refusal. Backspace must leave the cell text alone.
 */
export function planTableBackspace(
  part: OoxmlPart,
  layout: SemanticLayout,
  tableId: string,
  suggestingAuthor: string | undefined
): TableCommandPlan | null {
  const plan = planTableDeletion(part, layout, tableId, suggestingAuthor);
  if (plan.ok || !suggestingAuthor || plan.reason === TABLE_CARET_REASON) return plan;
  const planned = planTrackedTableDeletion(part, tableId, suggestingAuthor);
  return planned.ok && planned.ops.length === 0 ? plan : null;
}
