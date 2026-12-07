// Every query the editor answers, and what each returns. Split out of `editor.ts`, which
// re-exports these names, so the contract file stays within its size cap.

import type { ContentControlSummary, DocQueries, DocQueryResults } from './document.ts';
import type { ContentControlFilter, DocRange, Revision, RunFormatting, Watermark } from './types';
import type { TableContext } from './table-targets.ts';
import type { HyperlinkInfo } from './editor-read-models.ts';
import type { BookmarkSummary } from './editor-bookmarks.ts';
import type * as Chart from './chart.ts';
import type * as Embedded from './embedded-object.ts';

/**
 * Every query the editor answers, keyed by name with its arguments as the value.
 *
 * Extends {@link DocQueries} with the reads that only mean something against a live, laid-out
 * document: the selection, its formatting, the table or hyperlink under the caret.
 */
export interface EditorQueries
  extends DocQueries, Chart.EditorChartQueries, Embedded.EditorEmbeddedObjectQueries {
  selection: Record<never, never>;
  selectionFormatting: Record<never, never>;
  tableContext: Record<never, never>;
  hyperlinkAt: { pos?: number; fallbackHref?: string };
  selectedText: Record<never, never>;
  watermark: Record<never, never>;
  splitCellConfig: Record<never, never>;
  /** The numbering of the numbered list item at the caret, for a "Set numbering value" dialog. */
  listNumberingValue: Record<never, never>;
  contentControlAt: { filter?: ContentControlFilter };
  isInsideToc: { pos: number };
  trackedChanges: Record<never, never>;
  /** Every bookmark in the document, hidden ones included, in document order. */
  bookmarks: Record<never, never>;
}

/**
 * One query, as a discriminated union derived from {@link EditorQueries}.
 *
 * This is what `query` takes; {@link EditorQueryResults} says what each answers.
 */
export type EditorQuery = {
  [K in keyof EditorQueries]: { type: K } & EditorQueries[K];
}[keyof EditorQueries];

/** What each editor query returns. Keyed identically to `EditorQueries`. */
export interface EditorQueryResults
  extends
    DocQueryResults,
    Chart.EditorChartQueryResults,
    Embedded.EditorEmbeddedObjectQueryResults {
  selection: DocRange | null;
  selectionFormatting: RunFormatting | null;
  tableContext: TableContext | null;
  hyperlinkAt: HyperlinkInfo | null;
  selectedText: string;
  watermark: Watermark | null;
  splitCellConfig: { maxRows: number; maxCols: number } | null;
  /** Null when the caret is not in one numbered list item. */
  listNumberingValue: ListNumberingValue | null;
  contentControlAt: ContentControlSummary | null;
  isInsideToc: boolean;
  trackedChanges: readonly Revision[];
  bookmarks: readonly BookmarkSummary[];
}

/**
 * How a list marker draws its number. The format is `none`, with no prefix or suffix, when the
 * marker draws no number of its own, draws it more than once, or draws a number the editor
 * cannot count, such as one a header story counts on from another story. @public
 */
export interface ListMarkerFormat {
  /**
   * The format the marker draws the item's own number in (ST_NumberFormat, §17.18.59), such
   * as `decimal`: the level's `w:numFmt`, or `decimal` on a legal level (`w:isLgl`, §17.9.4).
   */
  readonly numFmt: string;
  /** The marker text before the item's own number, such as `3.` in `3.6.`. */
  readonly markerPrefix: string;
  /** The marker text after the item's own number, such as `.` in `3.6.`. */
  readonly markerSuffix: string;
}

/**
 * The numbering of the list item at the caret, which a "Set numbering value" dialog reads. The
 * `restartListNumbering` and `continueListNumbering` commands set the value. @public
 */
export interface ListNumberingValue extends ListMarkerFormat {
  /** The paragraph of the item. A dialog closes when the caret item is another one. */
  readonly paragraphId: string;
  /** The number of the item at the caret. */
  readonly value: number;
  /**
   * The marker format the item takes when it continues the earlier list: the earlier list's
   * level, with the higher numbers counted at the item. Null when the item cannot continue, or
   * when the editor cannot tell how the marker draws (see {@link ListMarkerFormat}).
   */
  readonly continueFormat: ListMarkerFormat | null;
  /** The number the item takes when it continues the earlier list, or null when it cannot. */
  readonly continueValue: number | null;
  /**
   * Why the item cannot continue an earlier list at a value, or null when
   * {@link continueValue} is set. It is the sentence that `can` returns as `reason` for
   * `continueListNumbering` with a `startAt`, with the code `unsupported`. In a header,
   * footer, or note story, the next number can be unknown: then a continue with a value is
   * refused, but a plain continue still runs. Pass it to `localizeDisabledReason` to show it.
   */
  readonly continueRefusal: string | null;
  /**
   * Why the item's numbering cannot change at all, or null: a heading level, a lock, a mode.
   * Pass it to `localizeDisabledReason` to show it.
   */
  readonly refusal: string | null;
}
