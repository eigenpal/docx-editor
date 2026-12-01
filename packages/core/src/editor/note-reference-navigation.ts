// The hover hint about opening a note from its number.
//
// The engine opens a note on a double click of its reference, a tap, or a click from assistive
// technology (`surface-pointer-note-press.ts`, `surface-pointer-note-clicks.ts`). The adapter
// preview tells a mouse user about the double click only where it opens the note.

import type { DocumentEditingMode } from '../contracts/editor-review.ts';
import type { EditorScope } from '../contracts/editor-scope.ts';

/**
 * Whether the hover preview of a note reference tells the reader to double-click it. Viewing
 * mode opens no note, and a double click on the reference of the open note does nothing.
 * Pass the snapshot's `editingMode` and `scope`.
 *
 * Shared adapter glue, not for hosts.
 *
 * @internal
 */
export function noteOpenHintShown(
  editingMode: DocumentEditingMode | undefined,
  activeScope: EditorScope | null,
  scopeId: string
): boolean {
  if (editingMode === 'viewing') return false;
  return !(activeScope?.kind === 'note' && activeScope.id === scopeId);
}
