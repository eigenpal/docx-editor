// Where the selection goes after a picture insert commits (issue 2303).
//
// An inline picture (`w:drawing` with `wp:inline`, ECMA-376 Part 1, 17.3.3.9 and 20.4.2.8) is
// one character of its run. Typed text after an insert goes after the picture, as it goes
// after inserted text, so the caret moves to the picture's end offset. The store op
// (`insertDrawing`) names no caret, and the selection kept its offset, in front of the picture.

import { parentNodeOf, paragraphOffsetIndex } from '@docx-editor.dev/core/store';
import { findNode } from '../store/package/ooxml-edit.ts';
import type { DocumentSelectionHistory } from './document-selection-history.ts';
import { groupMemberHooks } from './group-member-delete.ts';
import { hostDocumentOf } from './host-realm.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import { partOfNodeId } from './surface-scope.ts';

/** The position right after a drawing, in the paragraph that holds it, or null. */
export function positionAfterDrawing(
  surface: PaginatedSurface,
  drawingNodeId: string
): { readonly paragraphId: string; readonly offset: number } | null {
  const part = partOfNodeId(surface.session, drawingNodeId);
  if (!part) return null;
  let host = parentNodeOf(part, drawingNodeId);
  while (host && host.kind !== 'paragraph') host = parentNodeOf(part, host.id);
  const paragraph = host ? findNode(part, host.id) : null;
  if (paragraph?.kind !== 'paragraph') return null;
  const span = paragraphOffsetIndex(paragraph).spanOf(drawingNodeId);
  return span ? { paragraphId: paragraph.id, offset: span.end } : null;
}

const samePosition = (a: Position, b: Position) =>
  a.paragraphId === b.paragraphId && a.offset === b.offset;
type Position = { readonly paragraphId: string; readonly offset: number };

/**
 * Put a text caret after the new picture. A host caret write at a drawing's anchor selects
 * that drawing, and the position after the picture can be the anchor of the next drawing, for
 * example the selected picture that the paste went in front of. So the caret leaves the new
 * picture as a caret key does, toward its logical end: Right, or Left in a right-to-left line.
 */
function caretAfterPicture(surface: PaginatedSurface, id: string, after: Position): void {
  // The caret move must not take focus from a control outside the editor, for example an
  // input that the reader clicked while a dropped picture decoded.
  const host = surface.hostElement();
  const doc = hostDocumentOf(host);
  const focused = doc.activeElement;
  const outside = focused && focused !== doc.body && !host.contains(focused) ? focused : null;
  try {
    for (const key of ['right', 'left'] as const) {
      if (!surface.selectDrawing(id, after.paragraphId)) break;
      if (surface.leaveSelectedDrawing(key) && samePosition(surface.state().selection.head, after))
        return;
    }
    surface.setSelection({ anchor: after, head: after });
  } finally {
    if (outside?.isConnected && doc.activeElement !== outside && 'focus' in outside)
      (outside as HTMLElement).focus({ preventScroll: true });
  }
}

/**
 * Move the selection after a committed picture insert.
 *
 * The store checked the insert target (`commitGuard`) when it committed, so a selection that
 * moved after the commit does not make the insert stale. Such a move comes from the host, for
 * example a `change` listener, and it stays where the host put it. Otherwise a proposed
 * replacement selects the new picture, which follows the struck one, and any other insert puts
 * the caret after the picture.
 */
export function landAfterInsertedPicture(
  surface: PaginatedSurface,
  /** The new picture's drawing id. */
  id: string | undefined,
  selectionUnchanged: boolean,
  input: { readonly paragraphId: string; readonly replaceDrawingNodeId?: string }
): void {
  if (!id || !selectionUnchanged) return;
  if (input.replaceDrawingNodeId !== undefined && surface.editingMode() === 'suggest') {
    surface.selectDrawing(id, input.paragraphId);
    return;
  }
  const after = positionAfterDrawing(surface, id);
  if (after) caretAfterPicture(surface, id, after);
}

/**
 * The picture insert hooks of a surface: the insert opens an undo selection entry, and closes
 * it after the caret moves, so undo returns to where the insert started and redo to the caret
 * after the picture.
 */
export function pictureEditingHooks(
  surface: () => PaginatedSurface,
  history: Pick<DocumentSelectionHistory, 'begin'>
) {
  return {
    ...groupMemberHooks(surface),
    beginSelectionHistory: () => history.begin(),
    selection: () => surface().state().selection,
    afterInsert: (
      result: { readonly ok: boolean; readonly drawingNodeId?: string },
      input: { readonly paragraphId: string; readonly replaceDrawingNodeId?: string },
      started: { readonly anchor: Position; readonly head: Position }
    ) => {
      const { anchor, head } = surface().state().selection;
      const unchanged = samePosition(anchor, started.anchor) && samePosition(head, started.head);
      landAfterInsertedPicture(
        surface(),
        result.ok ? result.drawingNodeId : undefined,
        unchanged,
        input
      );
    },
  };
}
