/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/** Public types of the document compare engine. */

import type {
  CompareDocumentsEngineErrorCode,
  CompareDocumentsErrorCode,
  CompareDocumentsRefusalReason,
} from '@docx-editor.dev/core/editor';

export type { CompareDocumentsErrorCode, CompareDocumentsRefusalReason };

/** Options for {@link compareDocuments}. @public */
export interface CompareDocumentsOptions {
  /**
   * Author recorded on every revision. When absent, empty, or only white space, the revised
   * document's last author (`cp:lastModifiedBy`, then `dc:creator`), else `Comparison`.
   */
  readonly authorName?: string;
  /**
   * Record formatting differences as formatting revisions. Default `true`. When `false`, the
   * result takes the revised formatting untracked, so rejecting all changes gives the
   * original text with the revised formatting.
   */
  readonly detectFormatChanges?: boolean;
  /** Write the revisions without dates. Default `false`. */
  readonly removeDateAndTime?: boolean;
  /**
   * Keep the original's tracked changes, with their authors and dates, and record the
   * differences between the original's accepted state and the revised document on top of
   * them. Default `false`: the compare accepts the original's tracked changes first.
   *
   * Text the original inserts and the revised document drops becomes a deletion inside that
   * insertion. Text the original deletes and the revised document keeps comes back as an
   * insertion after that deletion. Accepting every change then gives the revised document,
   * and rejecting only this compare's changes gives the original with its tracked changes.
   * `revisionCount` counts only this compare's changes.
   *
   * The compare keeps insertions and deletions of text, paragraph marks, table rows, and
   * whole tables, and run and paragraph formatting changes. Other tracked changes in the
   * original, such as moves and table property changes, refuse with `unsupportedContent` and
   * the `originalRevisions` reason. Formatting that the original records a change on and the
   * revised document changes again refuses the same way, with or without
   * `detectFormatChanges`, and so does a result that the compare cannot prove keeps the
   * original's changes.
   */
  readonly keepOriginalRevisions?: boolean;
  /**
   * Revision timestamp. Defaults to the current time, truncated to the minute. A value that is
   * not a valid date refuses with `invalidOptions`.
   */
  readonly date?: Date;
}

/** Result of {@link compareDocuments}. @public */
export type CompareDocumentsResult =
  | {
      readonly ok: true;
      /**
       * The original document with the differences recorded as tracked changes. When nothing
       * changed, these are the original bytes.
       */
      readonly bytes: Uint8Array;
      /**
       * Tracked change items recorded in the body, headers, footers, notes, and the default
       * paragraph style. A replaced word counts as two items, a deletion and an insertion; the
       * review pane can show them as one replacement. Formatting revisions (run, paragraph,
       * section, table, row, and cell property changes) count too, so a result that holds any
       * revision has a count above zero.
       */
      readonly revisionCount: number;
      /**
       * Whether the result differs from the original. False when the documents have no
       * differences. Can be true with no revisions: the compare can change the document
       * without a tracked change. Examples are formatting with `detectFormatChanges: false`,
       * style definitions, and the original's own tracked changes, which a compare accepts.
       */
      readonly changed: boolean;
    }
  | {
      readonly ok: false;
      /** Why the compare was refused. `compareDocuments.errors.<code>` translates it. */
      readonly code: CompareDocumentsEngineErrorCode;
      /**
       * Set with `unsupportedContent`: what the refusal is about.
       * `compareDocuments.reasons.<reason>` translates it.
       */
      readonly reason?: CompareDocumentsRefusalReason;
      /**
       * Diagnostic detail, in English; not for display. It states the cause in plain words and,
       * for a limit, names the limit and its value.
       */
      readonly message: string;
    };
