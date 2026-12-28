// The whole blocks that a range deletion removes: covered tables and locked block controls.
//
// Suggesting marks each row of a covered table deleted (`w:trPr/w:del`, ECMA-376 Part 1
// §17.13.5.12), because a table (`w:tbl`, `CT_Tbl`, §17.4.37) has no deletion mark of its own.

import type { TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import type { SemanticPosition } from '@docx-editor.dev/core/layout';
import type { OoxmlPart } from '../store/package/ooxml-tree.ts';
import { planTrackedTableDeletion } from '../store/store/tree-op-table-tracked-deletion.ts';
import { validateTreeOp } from '../store/store/tree-ops.ts';
import { asSuggested } from './table-cell-structure-plan.ts';

type BlockOp = Parameters<TreeDocxSessionView['applyTreeOps']>[0][number];

/** How a tracked range takes the tables it covers. */
interface SuggestedRemovals {
  readonly ops: ReadonlyMap<string, readonly BlockOp[]>;
  /** The tables that stay in the tree until their row deletions are accepted. */
  readonly standing: ReadonlySet<string>;
}

export const NO_SUGGESTED_REMOVALS: SuggestedRemovals = { ops: new Map(), standing: new Set() };

/**
 * The ops that suggest the deletion of each table in `removable`. A table whose rows cannot all be
 * marked, for example because a row holds a locked control, leaves `removable`, and the range
 * strikes the text of its cells instead.
 */
export function suggestedTableRemovals(
  part: OoxmlPart,
  removable: Map<string, readonly string[]>,
  author: string
): SuggestedRemovals {
  const ops = new Map<string, readonly BlockOp[]>();
  const standing = new Set<string>();
  for (const tableId of [...removable.keys()]) {
    const planned = planTrackedTableDeletion(part, tableId, author);
    if (
      !planned.ok ||
      planned.ops.some((op) => validateTreeOp(part, asSuggested(part, op, author)) !== null)
    ) {
      removable.delete(tableId);
      continue;
    }
    ops.set(tableId, planned.ops);
    if (planned.ops[0]?.op !== 'deleteBlock') standing.add(tableId);
  }
  return { ops, standing };
}

/**
 * Adds each locked block control to the blocks a range removes whole. A control inside a
 * removable table goes with the table, and a table inside a removed control goes with it.
 */
export function mergeLockedBlocks(
  removable: Map<string, readonly string[]>,
  locked: Map<string, readonly string[]>
): void {
  for (const [controlId, paragraphs] of [...locked]) {
    const inner = new Set(paragraphs);
    const outer = [...removable.values()].some((taken) => taken.includes(paragraphs[0]!));
    if (outer) {
      locked.delete(controlId);
      continue;
    }
    for (const [tableId, taken] of [...removable]) {
      if (taken.every((id) => inner.has(id))) removable.delete(tableId);
    }
    removable.set(controlId, paragraphs);
  }
}

/** The ops that remove whole blocks: a table, or the node of a locked control. */
export function blockRemovalOps(
  removable: ReadonlyMap<string, readonly string[]>,
  locked: ReadonlyMap<string, readonly string[]>,
  suggested: SuggestedRemovals
): BlockOp[] {
  return [...removable.keys()].flatMap((blockId): readonly BlockOp[] =>
    locked.has(blockId)
      ? [{ op: 'removeContentControl', controlId: blockId, keepContent: false }]
      : (suggested.ops.get(blockId) ?? [{ op: 'deleteBlock', blockId }])
  );
}

/** The blocks and rows that `ops` remove, or suggest to remove, with everything in them. */
export function removedBlockIds(ops: readonly BlockOp[]): ReadonlySet<string> {
  return new Set(
    ops.flatMap((op) =>
      op.op === 'deleteBlock' ? [op.blockId] : op.op === 'deleteTableRow' ? [op.rowId] : []
    )
  );
}

/** The start of the paragraph after a range, else the end of the one before it. */
export function paragraphBeside(
  order: readonly string[],
  firstIndex: number,
  lastIndex: number,
  textOf: (paragraphId: string) => string
): SemanticPosition | null {
  const next = order[lastIndex + 1];
  if (next !== undefined) return { paragraphId: next, offset: 0 };
  const previous = order[firstIndex - 1];
  return previous === undefined ? null : { paragraphId: previous, offset: textOf(previous).length };
}
