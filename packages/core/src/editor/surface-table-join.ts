// Delete at the end of a paragraph that a table follows.
//
// The paragraph joins into the first paragraph of the table's first cell (`tbl`, ECMA-376 Part 1
// §17.4.37; `tc`, §17.4.65), through the `joinIntoTable` op (`tree-op-join-into-table.ts`). The
// caret lands where the moved content ends. Suggesting mode cannot propose this join, so it is
// refused with a reason instead of being approximated.

import { tableParagraphAfter } from '../store/store/tree-op-join-into-table.ts';
import type { TreeDocOp } from '../store/store/tree-op-types.ts';
import { TABLE_JOIN_SUGGESTING_REFUSAL } from './section-break-edits.ts';
import type { SemanticPosition } from '../layout/semantic-interaction.ts';
import { partOfNodeId } from './surface-scope.ts';

/** The join edit and the caret after it. */
export interface TableJoin {
  readonly op: TreeDocOp;
  readonly caret: SemanticPosition;
}

/**
 * The table join for Delete at `position`, the end of its paragraph in `session`, when `nextId` is the first
 * paragraph of a table that follows it. A string is the refusal reason. Null when no table
 * follows, so Delete joins the next paragraph as usual.
 */
export function tableJoinAt(
  session: Parameters<typeof partOfNodeId>[0],
  position: SemanticPosition,
  nextId: string,
  suggesting: boolean
): TableJoin | string | null {
  // The paragraph's own story: a table join also runs in a header, a footer, or a note.
  const part = partOfNodeId(session, position.paragraphId) ?? session.part();
  if (tableParagraphAfter(part, position.paragraphId)?.id !== nextId) return null;
  if (suggesting) return TABLE_JOIN_SUGGESTING_REFUSAL;
  return {
    op: { op: 'joinIntoTable', paragraphId: position.paragraphId },
    caret: { paragraphId: nextId, offset: position.offset },
  };
}
