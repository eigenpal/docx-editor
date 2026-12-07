/**
 * List numbering, table of contents, and field result commands for the Editor facade.
 *
 * Separated from `editor.ts` so the facade file stays under the max-lines gate. Re-exported
 * from `editor.ts`, so consumers keep importing `@docx-editor.dev/core/contracts/editor`.
 */

/** Restart or continue the numbering of a list (`w:numPr`, ECMA-376 §17.3.1.19). */
export interface EditorListNumberingCommands {
  /**
   * Restart the numbered list at the caret. The caret item and the later items of its list
   * count again from `startAt` (default 1), a whole number from 0 to 9999, the editor's limit
   * for `w:start` (§17.9.25). The list gets a new `w:num` instance with a `w:startOverride`
   * (ECMA-376 §17.9.26). On a sub-level, the items from the next higher item that restarts
   * the level (`w:lvlRestart`, §17.9.10) on stay in the old list. A caret that is not in a
   * numbered list item, or in a heading numbered through its style, is refused.
   */
  restartListNumbering: { startAt?: number };
  /**
   * Continue the numbered list before the caret's list. The caret must be in the first item
   * of its list. That item and the later items of its list move to the earlier list's
   * `w:numId` (ECMA-376 §17.9.18) and count on from its last number. `startAt`, from that
   * next number (a plain continue) to 9999, skips to the value with a new `w:num` that
   * overrides the start of the item's level (§17.9.8, §17.9.26). A lower value, or one above
   * 9999, is refused with `invalidArgs`. When the earlier list already counts past 9999, run
   * the continue without `startAt`.
   */
  continueListNumbering: { startAt?: number };
}

/** Insert, refresh, and remove a table of contents, and update cached field results. */
export interface EditorFieldCommands {
  /**
   * Insert a generated, hyperlink-enabled TOC for heading levels 1–3 at the selection. Refuses
   * with `unsupported` and the reason "the document already has a table of contents; refresh
   * it instead" while the body has a table of contents built from headings or entry fields;
   * run `refreshToc` instead. A list of figures or tables does not block it.
   */
  insertToc: Record<never, never>;
  refreshToc: { tocId?: string; mode?: 'entire' | 'pageNumbers' };
  /**
   * Remove a table of contents: its field, or the table of contents control around it with
   * its heading. Text before and after the field stays. Without `tocId`, removes the table of
   * contents last right-clicked, the one at the selection, or the only one. One undo step.
   * Refuses with `notFound` when there is none, and while suggesting.
   */
  removeToc: { tocId?: string };
  /**
   * Update the cached results of REF, NOTEREF, and PAGEREF fields from the values the engine
   * computes, as one undo step. `scope` `'selection'` (the default) updates the fields the
   * selection touches; `'document'` updates every one in the body and the notes, and also
   * rebuilds every table of contents in the body, as `refreshToc` with the `entire` mode does.
   * A table of contents with `w:fldLock` keeps its rows. The field instruction is never
   * executed. A REF with a number switch updates only to a value that reproduced its saved
   * result on open. Refuses with `notFound` when there is no field, with `unsupported` while
   * suggesting or when the engine cannot compute the field, and with `locked` for protected
   * content. When one part is refused after another part changed the document, the command
   * succeeds with `changed: true`, the written part is one undo step, and
   * `snapshot().lastRejection` gives the reason of the refused part. The command fails only
   * when it changed nothing. The selection stays; a caret in the rows of a table of contents
   * that the update rebuilds moves to the first new row, or next to the table when it has
   * none. See `EditorSnapshot.fieldUpdate`.
   */
  updateFields: { scope?: 'selection' | 'document' };
}
