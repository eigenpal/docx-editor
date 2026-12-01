// Note reads: the hover preview and the displayed mark of one note.
// Split from `editor.ts`, which re-exports it.

import type { ViewScope } from './editor-scope.ts';

/**
 * The open footnote or endnote, with the mark the pages show for it.
 *
 * `EditorSnapshot.activeNote` holds it, and the `useNoteScopeState` hook and composable return
 * it.
 *
 * @public
 */
export type ActiveNoteScope = Extract<ViewScope, { kind: 'note' }> & {
  /**
   * The number or symbol the pages show for the open note, as `getNoteDisplayMark(id)` returns
   * it. `null` when the note has a custom mark, or when no laid-out page holds the note yet. Use
   * it, not `id`, to name the note to a person.
   */
  readonly displayMark: string | null;
};

/** Reads that name and preview one footnote or endnote. @public */
export interface EditorNoteReads {
  /** Plain-text note preview for hover chrome. */
  getNotePreviewText(scopeId: string): string | null;

  /**
   * The number or symbol that the pages show for a note, in its numbering format.
   *
   * Use it to name a note to a person. The note id in `scopeId` only pairs the note with its
   * reference, and it is not the number the reader sees.
   *
   * The mark can change without a document edit, for example when notes restart on each page
   * and a font finishes loading. Read it again after a `change` or `selectionChange` event: the
   * editor fires `selectionChange` when a relayout changes the mark of the open note. The marks
   * of notes that are not open can change after a relayout with no event, so read them on
   * demand.
   *
   * @param scopeId - The note scope id, `footnote:<id>` or `endnote:<id>`.
   * @returns The displayed mark, for example `"3"` or `"iii"`. Returns `null` when the note uses
   * a custom mark, or when the layout has not placed the note yet.
   */
  getNoteDisplayMark(scopeId: string): string | null;
}
