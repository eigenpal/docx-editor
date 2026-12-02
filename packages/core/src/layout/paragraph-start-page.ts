// Where a paragraph's text starts when the paragraph opens with a page break (layout lane,
// DOM-free).
//
// The break lays out as its own fragment at the end of the previous page, and the text starts
// in the next fragment. Every consumer that names "the page of a heading" reads it here: table
// of contents rows, PAGEREF results, link and bookmark jumps, PDF destinations, and Markdown
// pages. One rule keeps them on the same page.

import { PAGE_BREAK_CHAR } from '@docx-editor.dev/core/store';
import type { PageRecord, ParagraphFragmentRecord } from './semantic-records.ts';
import { paragraphFragmentsOf } from './semantic-record-queries.ts';

/** The text a column break lays out as (`hardBreakText`). */
const COLUMN_BREAK_TEXT = '\n';

/**
 * Whether a paragraph fragment holds only page or column breaks.
 *
 * Each line ends in such a break, holds no drawing, and its spans are empty or the break's
 * own character: `\f` for a page break, `\n` for a column break. A column break in a
 * one-column section, or in the last column, moves the text to the next page the same way.
 */
export function isBreakOnlyFragment(fragment: ParagraphFragmentRecord): boolean {
  if (fragment.lines.length === 0) return false;
  return fragment.lines.every((line) => {
    if (line.breakAfter === undefined || line.drawings?.length) return false;
    const breakText = line.breakAfter === 'page' ? PAGE_BREAK_CHAR : COLUMN_BREAK_TEXT;
    return line.spans.every((span) => span.text === '' || span.text === breakText);
  });
}

/** Where the text of a paragraph that opens with page or column breaks starts. @internal */
export interface LeadingBreakTextStart {
  /** The index of the paragraph's first fragment that is not break-only. */
  readonly fragmentIndex: number;
  /** The model offset where that fragment starts. */
  readonly offset: number;
}

const textStartMemos = new WeakMap<
  readonly PageRecord[],
  ReadonlyMap<string, LeadingBreakTextStart>
>();

/**
 * The text start of every body paragraph that opens with page or column breaks, by paragraph id.
 *
 * A paragraph without a leading page break, or one made only of breaks, has no entry. Built
 * once per page list, so a caller can ask for many paragraphs without walking the layout again.
 *
 * @internal
 */
export function leadingBreakTextStarts(
  pages: readonly PageRecord[]
): ReadonlyMap<string, LeadingBreakTextStart> {
  const memo = textStartMemos.get(pages);
  if (memo) return memo;
  const starts = new Map<string, LeadingBreakTextStart>();
  const opened = new Set<string>();
  for (const page of pages) {
    for (const fragment of paragraphFragmentsOf(page)) {
      const id = fragment.paragraphId;
      if (opened.has(id) || isBreakOnlyFragment(fragment)) continue;
      opened.add(id);
      if (fragment.fragmentIndex > 0) {
        starts.set(id, { fragmentIndex: fragment.fragmentIndex, offset: fragment.range.start });
      }
    }
  }
  textStartMemos.set(pages, starts);
  return starts;
}

const breakOnlyTargetMemos = new WeakMap<
  readonly PageRecord[],
  ReadonlyMap<string, BreakOnlyTarget>
>();

/** Where the text after a paragraph made only of breaks starts, and on which page. */
interface BreakOnlyTarget {
  readonly paragraphId: string;
  readonly offset: number;
  readonly page: PageRecord;
}

/**
 * The text that follows each body paragraph made only of page or column breaks, by paragraph id.
 *
 * Such a paragraph lays out at the bottom of a page, and the next paragraph's text starts the
 * page after it. A paragraph with no text after it in the same story has no entry.
 */
function breakOnlyParagraphTargets(
  pages: readonly PageRecord[]
): ReadonlyMap<string, BreakOnlyTarget> {
  const memo = breakOnlyTargetMemos.get(pages);
  if (memo) return memo;
  const targets = new Map<string, BreakOnlyTarget>();
  const opened = new Set<string>();
  let pending: string[] = [];
  for (const page of pages) {
    for (const fragment of paragraphFragmentsOf(page)) {
      const id = fragment.paragraphId;
      if (opened.has(id)) continue;
      if (isBreakOnlyFragment(fragment)) {
        if (!pending.includes(id)) pending.push(id);
        continue;
      }
      opened.add(id);
      for (const waiting of pending) {
        if (waiting !== id) {
          targets.set(waiting, { paragraphId: id, offset: fragment.range.start, page });
        }
      }
      pending = [];
    }
  }
  breakOnlyTargetMemos.set(pages, targets);
  return targets;
}

/**
 * Move a position inside leading breaks to the start of the text after them.
 *
 * A bookmark at the front of a heading that opens with a page break sits before the break, at
 * the bottom of the previous page. A jump to it shows the heading text instead. The same holds
 * for a bookmark that starts in a paragraph made only of breaks: inserting a page break at the
 * start of a heading leaves the bookmark start there, in front of the heading paragraph. Any
 * other position comes back unchanged.
 */
export function pastLeadingBreaks(
  pages: readonly PageRecord[],
  position: { readonly paragraphId: string; readonly offset: number }
): { readonly paragraphId: string; readonly offset: number } {
  const start = leadingBreakTextStarts(pages).get(position.paragraphId);
  if (start) {
    return position.offset < start.offset
      ? { paragraphId: position.paragraphId, offset: start.offset }
      : position;
  }
  const target = breakOnlyParagraphTargets(pages).get(position.paragraphId);
  return target ? { paragraphId: target.paragraphId, offset: target.offset } : position;
}

/**
 * The page on which each wanted paragraph starts, in page order.
 *
 * That is the page of the paragraph's first fragment that is not break-only, so a heading
 * that opens with a page break starts on the page of its text. A paragraph made only of
 * breaks takes the page of the text after it: inserting a page break at the start of a
 * bookmarked heading leaves the bookmark start in such a paragraph, and a page reference to
 * that bookmark names the page of the heading (`PAGEREF`, ECMA-376 Part 1 §17.16.5.45). A
 * paragraph made only of breaks with no text after it keeps the page of its first fragment.
 */
export function paragraphStartPages(
  pages: readonly PageRecord[],
  wanted: ReadonlySet<string>
): ReadonlyMap<string, PageRecord> {
  const textStarts = leadingBreakTextStarts(pages);
  const breakOnly = breakOnlyParagraphTargets(pages);
  const result = new Map<string, PageRecord>();
  for (const page of pages) {
    if (result.size >= wanted.size) break;
    for (const fragment of paragraphFragmentsOf(page)) {
      const id = fragment.paragraphId;
      if (!wanted.has(id) || result.has(id)) continue;
      // Skip the break-only fragments in front of the text.
      const textStart = textStarts.get(id);
      if (textStart && fragment.fragmentIndex < textStart.fragmentIndex) continue;
      result.set(id, breakOnly.get(id)?.page ?? page);
    }
  }
  return result;
}
