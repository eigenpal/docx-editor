// Note reads: the hover preview and the displayed mark of one note.
// Split from `editor.ts`, which re-exports it.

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
   * editor fires `selectionChange` when a relayout changes the mark of the open note.
   *
   * @param scopeId - The note scope id, `footnote:<id>` or `endnote:<id>`.
   * @returns The displayed mark, for example `"3"` or `"iii"`. Returns `null` when the note uses
   * a custom mark, or when the layout has not placed the note yet.
   */
  getNoteDisplayMark(scopeId: string): string | null;
}
