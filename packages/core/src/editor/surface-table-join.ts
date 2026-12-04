// Delete at the end of a paragraph that a table follows.
//
// The paragraph joins into the first paragraph of the table's first cell (`tbl`, ECMA-376 Part 1
// §17.4.37; `tc`, §17.4.65), through the `joinIntoTable` op (`tree-op-join-into-table.ts`). The
// caret lands where the moved content ends. When a table comes before the paragraph too, the op
// also merges the two tables. Suggesting mode cannot propose the join: Delete then leaves the
// document as it is, and on an empty paragraph it moves the caret to the start of the first cell.
// `forwardJoinAt` is Delete's whole join plan at the end of a paragraph, so the surface only
// applies it.

import { tableParagraphAfter } from '../store/store/tree-op-join-into-table.ts';
import type { TreeDocOp } from '../store/store/tree-op-types.ts';
import type { SemanticPosition } from '../layout/semantic-interaction.ts';
import { partOfNodeId } from './surface-scope.ts';
import type { createHiddenMarkEditing } from './hidden-mark-joins.ts';

/** The join edit and the caret after it. */
export interface TableJoin {
  readonly op: TreeDocOp;
  readonly caret: SemanticPosition;
}

/**
 * The table join for Delete at `position`, the end of its paragraph in `session`, when `nextId`
 * is the first paragraph of a table that follows it. Null when no table follows, so Delete joins
 * the next paragraph as usual. While suggesting, `'step'` moves the caret into the first cell (an
 * empty paragraph) and `'stay'` leaves the caret where it is: a suggested deletion of the
 * paragraph mark cannot record the join, and the key does nothing else.
 */
export function tableJoinAt(
  session: Parameters<typeof partOfNodeId>[0],
  position: SemanticPosition,
  nextId: string,
  suggesting: boolean
): TableJoin | 'step' | 'stay' | null {
  // The paragraph's own story: a table join also runs in a header, a footer, or a note.
  const part = partOfNodeId(session, position.paragraphId) ?? session.part();
  if (tableParagraphAfter(part, position.paragraphId)?.id !== nextId) return null;
  // `position` is the end of the paragraph, so offset 0 is an empty paragraph.
  if (suggesting) return position.offset === 0 ? 'step' : 'stay';
  return {
    op: { op: 'joinIntoTable', paragraphId: position.paragraphId },
    caret: { paragraphId: nextId, offset: position.offset },
  };
}

/** Delete's join at the end of a paragraph: the ops, and the caret when it moves. */
export interface ForwardJoin {
  readonly ops: readonly TreeDocOp[];
  readonly caret?: SemanticPosition;
}

/**
 * Delete's join at `position`, the end of its paragraph, with `nextId` after it in paragraph
 * order. A table that follows takes the paragraph into its first cell ({@link tableJoinAt});
 * otherwise the hidden-mark join applies, else a plain `joinParagraphs`. `'step'` moves the caret
 * to the start of `nextId` (over field-code paragraphs, or into a table while suggesting);
 * `'stay'` changes nothing. `author` is the suggesting author.
 */
export function forwardJoinAt(
  session: Parameters<typeof partOfNodeId>[0],
  hiddenMarks: Pick<ReturnType<typeof createHiddenMarkEditing>, 'forwardJoinOps'>,
  position: SemanticPosition,
  nextId: string,
  author: string | undefined
): ForwardJoin | 'step' | 'stay' {
  const table = tableJoinAt(session, position, nextId, author !== undefined);
  if (table === 'step' || table === 'stay') return table;
  if (table) return { ops: [table.op], caret: table.caret };
  const forward = hiddenMarks.forwardJoinOps(position.paragraphId, nextId);
  if (forward === 'step') return forward;
  return {
    ops: forward ?? [{ op: 'joinParagraphs', firstId: position.paragraphId, secondId: nextId }],
  };
}
