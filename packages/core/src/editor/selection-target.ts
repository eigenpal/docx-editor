// The paragraphs a `setSelection` command names, checked before the selection moves.
//
// Both ends name a w:p (CT_P, ECMA-376 Part 1 §17.3.1.22). A host can keep a range while an edit
// removes one of those paragraphs. The selection must then stay where it is: a range with one
// end that names nothing is not a range that anyone selected.

import type { SemanticSelection } from '@docx-editor.dev/core/layout';
import type { ExecResult } from '../contracts/editor.ts';
import { findNode } from '../store/package/ooxml-edit.ts';
import { selectionsEqual } from './dom-selection.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import { partOfNodeId, storyScopeOfPartName } from './surface-scope.ts';

/** Whether the id names a paragraph of the body, or of a header, footer, or note story. */
function inStory({ session }: PaginatedSurface, paragraphId: string): boolean {
  const part = partOfNodeId(session, paragraphId);
  if (!part || findNode(part, paragraphId)?.kind !== 'paragraph') return false;
  if (part.name === session.part().name) return true;
  // A part that no story shows, as the comments, falls back to the body scope.
  return storyScopeOfPartName(session, part.name, { kind: 'body' }).kind !== 'body';
}

/**
 * The refusal of a selection with an end that names no paragraph, or null. A missing paragraph
 * is in no story, so ask this before the checks that compare the stories of the two ends.
 * Indexed lookups only, so a paragraph that a large opening has not laid out yet is valid.
 */
export function missingEndRefusal(
  surface: PaginatedSurface,
  { anchor, head }: SemanticSelection
): ExecResult | null {
  const valid =
    inStory(surface, head.paragraphId) &&
    (anchor.paragraphId === head.paragraphId || inStory(surface, anchor.paragraphId));
  // The reason names the target, as `resolveDocTargetSelection` does. The caret is still valid.
  return valid ? null : { ok: false, code: 'notFound', reason: 'the paragraph was not found' };
}

/**
 * Land buffered typing before the selection moves to a checked target, and check the target
 * again: the typing can replace a selection that holds the target paragraph. The typed text then
 * stays, and the move is refused. The same position keeps the buffer, as
 * `PaginatedSurface.setSelection` does.
 */
export function landTypingBeforeMove(
  surface: PaginatedSurface,
  selection: SemanticSelection
): ExecResult | null {
  if (selectionsEqual(selection, surface.state().selection)) return null;
  const revision = surface.session.packageRevision();
  try {
    surface.flushPendingInput();
  } catch (error) {
    if (surface.session.packageRevision() === revision) throw error;
    // The text landed, and then a host listener threw. The move still runs, and the error
    // reports as it does when the move itself lands the text.
    queueMicrotask(() => {
      throw error;
    });
  }
  return missingEndRefusal(surface, selection);
}
