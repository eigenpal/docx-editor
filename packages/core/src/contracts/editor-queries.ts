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
  contentControlAt: ContentControlSummary | null;
  isInsideToc: boolean;
  trackedChanges: readonly Revision[];
  bookmarks: readonly BookmarkSummary[];
}
