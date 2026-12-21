// Where a paragraph's text starts when the paragraph opens with a page break (layout lane,
// DOM-free).
//
// The break lays out as its own fragment at the end of the previous page, and the text starts
// in the next fragment. Every consumer that names "the page of a heading" reads it here: table
// of contents rows, PAGEREF results, link and bookmark jumps, PDF destinations, and Markdown
// pages. One rule keeps them on the same page.

import { PAGE_BREAK_CHAR } from '@docx-editor.dev/core/store';
import { createRecentRootCache } from '../store/store/recent-root-cache.ts';
import { weakRefOf, type WeakRefOf } from '../store/package/weak-ref.ts';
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

type Pages = readonly PageRecord[];
type Point = { readonly paragraphId: string; readonly offset: number };
type Starts = ReadonlyMap<string, LeadingBreakTextStart>;

// ECMA-376 Part 1: a w:br (CT_Br, §17.3.3.1) in a w:p (CT_P, §17.3.1.22)
// restarts text according to its type (ST_BrType, §17.18.4). A destination
// follows page and column breaks, including consecutive break-only paragraphs.
function cursor() {
  return {
    next: 0,
    opening: false,
    starts: new Map<string, LeadingBreakTextStart>(),
    targets: new Map<string, { point: Point; final: boolean }>(),
    pending: new Map<string, 'column' | 'page' | 'ended'>(),
    columnTails: new Set<string>(),
    continuing: new Set<string>(),
    completed: new Set<string>(),
  };
}
type Cursor = ReturnType<typeof cursor>;

function weight(state: Cursor) {
  return (
    state.starts.size +
    state.targets.size +
    state.pending.size +
    state.columnTails.size +
    state.continuing.size +
    state.completed.size
  );
}

// A split table row can interleave the fragments of different cells.
// A break-only paragraph has a tentative target until paragraphEnd. If its
// own text appears later, its text start takes precedence over that target.
function advance(state: Cursor, pages: Pages, limit: number, requested?: string) {
  const { starts, targets, pending, columnTails, continuing, completed } = state;
  // Keep the certainty of known destinations when completed IDs expire.
  // A target in another cell can still be provisional.
  const resolved = (id: string) =>
    (starts.has(id) && !columnTails.has(id)) ||
    targets.get(id)?.final ||
    completed.has(id) ||
    continuing.has(id);
  if (requested !== undefined && resolved(requested)) return;
  while (state.next < pages.length) {
    const page = pages[state.next++]!;
    const remember = state.opening || (requested !== undefined && state.next < pages.length);
    for (const fragment of paragraphFragmentsOf(page)) {
      const id = fragment.paragraphId;
      if (continuing.has(id)) {
        if (fragment.paragraphEnd) {
          continuing.delete(id);
          if (remember && !starts.has(id)) completed.add(id);
        }
        continue;
      }
      if (isBreakOnlyFragment(fragment)) {
        pending.set(
          id,
          fragment.paragraphEnd
            ? 'ended'
            : fragment.lines.at(-1)!.breakAfter === 'column'
              ? 'column'
              : 'page'
        );
        continue;
      }
      // A mark after the last column break belongs to the new page. Keep
      // its actual position for PAGEREF (§17.16.5.45) and an explicit caret.
      // Only a jump from before the break can continue to the next text.
      // A split page mark (w:splitPgBreakAndParaMark, CT_OnOff, ECMA-376
      // Part 4 §14.8.3.38) takes a real line and always stops the jump.
      if (
        pending.get(id) === 'column' &&
        fragment.paragraphEnd &&
        fragment.fragmentIndex > 0 &&
        fragment.range.start === fragment.range.end &&
        fragment.lines.every(
          (line) => !line.drawings?.length && line.spans.every((span) => !span.text)
        )
      ) {
        starts.set(id, { fragmentIndex: fragment.fragmentIndex, offset: fragment.range.start });
        columnTails.add(id);
        pending.set(id, 'ended');
        continue;
      }
      if (!fragment.paragraphEnd) continuing.add(id);
      else if (remember && fragment.fragmentIndex === 0) completed.add(id);
      if (fragment.fragmentIndex > 0) {
        starts.set(id, { fragmentIndex: fragment.fragmentIndex, offset: fragment.range.start });
        targets.delete(id);
      }
      if (pending.size) {
        // A field instruction can span paragraphs. Layout keeps the
        // paragraph that owns w:instrText (CT_Text, §17.16.23) as the
        // fragment name. Its first visible line can belong to the result
        // after w:fldChar (CT_FldChar, §17.16.18) in another paragraph.
        const first = fragment.lines[0]?.range;
        const point =
          first && first.paragraphId !== id
            ? { paragraphId: first.paragraphId, offset: first.start }
            : { paragraphId: id, offset: fragment.range.start };
        for (const [waiting, ended] of pending) {
          if (waiting === id) continue;
          targets.set(waiting, { point, final: ended === 'ended' });
        }
        pending.clear();
      }
    }
    const found = requested !== undefined && resolved(requested);
    // Forgetting a completed ID may advance the next query farther. It never
    // invalidates a destination or makes a retained cursor repeat a page.
    if (weight(state) > limit) completed.clear();
    if (found) break;
  }
  if (state.next === pages.length && !state.opening) {
    completed.clear();
    continuing.clear();
    pending.clear();
  }
}

/** Internal factory for the bounded layout reader and its small-budget tests. */
export function createLeadingBreakReader(maxEntries = 10_000) {
  // History may hold hundreds of page lists. Allow four active layouts and
  // never keep a closed document alive. A null cursor requests exact uncached
  // evaluation on subsequent lookups for an oversized layout.
  const recent = createRecentRootCache<Cursor | null>(4);
  const published = new WeakMap<Pages, WeakRefOf<Starts>>();
  let fallbacks = 0;
  function read(pages: Pages, requested?: string, held?: Cursor, opening = false) {
    const cached = recent.get(pages);
    let state = held ?? cached ?? cursor();
    if (opening && !state.opening) {
      // A previous complete read released ordinary placed IDs. Reacquire
      // only the prefix we need, once, within the same retention budget.
      if (state.next === pages.length) {
        if (
          requested !== undefined &&
          (state.starts.has(requested) || state.targets.get(requested)?.final)
        )
          return state;
        state = cursor();
      }
      state.opening = true;
    }
    if (state.next < pages.length) advance(state, pages, maxEntries, requested);
    if (cached === null) return state;
    if (weight(state) > maxEntries) {
      recent.set(pages, null);
      fallbacks++;
    } else if (!cached || (opening && state !== cached)) recent.set(pages, state);
    return state;
  }
  function all(pages: Pages): Starts {
    // Preserve identity while a caller holds a complete map, even on eviction.
    const held = published.get(pages)?.deref();
    if (held) return held;
    const starts = read(pages).starts;
    published.set(pages, weakRefOf(starts));
    return starts;
  }
  function resolve({ starts, targets, columnTails }: Cursor, position: Point): Point {
    const { paragraphId, offset } = position;
    const start = starts.get(paragraphId);
    if (start && offset >= start.offset) return position;
    if (start && !columnTails.has(paragraphId)) return { paragraphId, offset: start.offset };
    return targets.get(paragraphId)?.point ?? position;
  }
  return {
    point(pages: Pages, position: Point) {
      return resolve(read(pages, position.paragraphId), position);
    },
    // A placed paragraph can be its own destination. Only an unresolved
    // break or an unplaced paragraph needs the opening model fallback.
    openingPoint(pages: Pages, position: Point): Point | undefined {
      const id = position.paragraphId;
      const state = read(pages, id, undefined, true);
      if (
        (state.starts.has(id) &&
          (!state.columnTails.has(id) || position.offset >= state.starts.get(id)!.offset)) ||
        state.completed.has(id) ||
        state.continuing.has(id) ||
        state.targets.get(id)?.final
      )
        return resolve(state, position);
      return undefined;
    },
    // An export may need thousands of destinations. Keep its walk alive for
    // that batch alone, even when it outgrows the shared retention budget.
    batch(pages: Pages) {
      let held: Cursor | undefined;
      return (position: Point) => {
        held = read(pages, position.paragraphId, held);
        return resolve(held, position);
      };
    },
    all,
    get retentionFallbacks() {
      return fallbacks;
    },
  };
}

const reader = createLeadingBreakReader();

/** Resolve positions during a single synchronous export. @internal */
export const leadingBreakBatch = reader.batch;

/** A position with a known destination in a partial layout. @internal */
export const openingBreakPosition = reader.openingPoint;

/** Count only cursor overflows. Ordinary lookups perform no diagnostic writes. @internal */
export function leadingBreakFallbacks(): number {
  return reader.retentionFallbacks;
}

/** All first text fragments after leading breaks. Never expose a partial map. @internal */
export function leadingBreakTextStarts(
  pages: readonly PageRecord[]
): ReadonlyMap<string, LeadingBreakTextStart> {
  return reader.all(pages);
}

/** Move a position inside leading breaks to the text after them, if any. */
export function pastLeadingBreaks(
  pages: readonly PageRecord[],
  position: { readonly paragraphId: string; readonly offset: number }
): { readonly paragraphId: string; readonly offset: number } {
  return reader.point(pages, position);
}

/**
 * The page on which each wanted paragraph starts, in page order.
 *
 * That is the page of the paragraph's first fragment that is not break-only, so a heading
 * that opens with a page break starts on the page of its text. A paragraph whose fragments
 * are all break-only keeps the page of its first fragment.
 */
export function paragraphStartPages(
  pages: readonly PageRecord[],
  wanted?: ReadonlySet<string>
): ReadonlyMap<string, PageRecord> {
  if (wanted?.size === 0) return new Map();
  const textStarts = leadingBreakTextStarts(pages);
  const result = new Map<string, PageRecord>();
  for (const page of pages) {
    if (wanted && result.size >= wanted.size) break;
    for (const fragment of paragraphFragmentsOf(page)) {
      const id = fragment.paragraphId;
      if ((wanted && !wanted.has(id)) || result.has(id)) continue;
      // Skip the break-only fragments in front of the text.
      const textStart = textStarts.get(id);
      if (textStart && fragment.fragmentIndex < textStart.fragmentIndex) continue;
      result.set(id, page);
    }
  }
  return result;
}
