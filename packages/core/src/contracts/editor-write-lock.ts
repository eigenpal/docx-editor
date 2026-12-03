/**
 * Why the editor refuses edits at the selection.
 *
 * - `refresh`: an external document refresh is in progress. It ends when the refresh ends.
 * - `preview`: a preview of other wording is open over the document. Commit or discard it.
 * - `readOnly`: the host opened the document read-only (`mode: 'view'`), or the document
 *   cannot be edited. The host decides.
 * - `viewing`: the reader chose the viewing mode. Switch to editing or suggesting.
 * - `protected`: the document's `w:documentProtection` (ECMA-376 Part 1, §17.15.1.29)
 *   allows only comments, only form fields, or no edits.
 * - `tableOfContents`: the selection is in a generated table of contents. Refresh it, or
 *   move the selection out of it.
 * - `contentLocked`: a content control's `w:lock` (§17.5.2.23) forbids edits to its content.
 * - `dataBound`: a content control's `w:dataBinding` (§17.5.2.6) ties its content to a
 *   custom XML part.
 *
 * @public
 */
export type EditorWriteLockCode =
  | 'refresh'
  | 'preview'
  | 'readOnly'
  | 'viewing'
  | 'protected'
  | 'tableOfContents'
  | 'contentLocked'
  | 'dataBound';

/**
 * Why the editor refuses edits at the selection: a stable `code` for chrome and logic, and
 * the engine's `reason` sentence in English. Translate from `code`; show `reason` only as a
 * fallback.
 *
 * @public
 */
export interface EditorWriteLock {
  /** The state that refuses edits. Stable across releases; chrome translates from it. */
  readonly code: EditorWriteLockCode;
  /** The engine's sentence for the state, in English. Not translated. */
  readonly reason: string;
}
