// The hover hint about opening a note from its number.
//
// The engine opens a note on a double click of its reference, a tap, or a click from assistive
// technology (`surface-pointer-note-press.ts`, `surface-pointer-note-clicks.ts`). The adapter
// preview tells a mouse user about the double click only where it opens the note.

/**
 * Whether the hover preview of a note reference tells the reader to double-click it. Viewing
 * mode opens no note, and a double click on the reference of the open note does nothing.
 *
 * @param viewing - Whether the editor is in viewing mode.
 * @param activeNoteId - The scope id of the open note (`footnote:1`), or null when no note is open.
 * @param scopeId - The scope id of the note that the previewed reference cites.
 *
 * Shared adapter glue, not for hosts.
 *
 * @internal
 */
export function noteOpenHintShown(
  viewing: boolean,
  activeNoteId: string | null,
  scopeId: string
): boolean {
  return !viewing && activeNoteId !== scopeId;
}
