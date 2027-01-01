import { isBlockLabel } from './paragraph-markup-metadata.ts';
// Paragraph order across the laid-out document.
//
// Paragraphs follow source order, independent of physical bidi positions, taken from the LINES for
// the same reason — a resolved display mode can lay several paragraphs out as one fragment,
// and a paragraph missing from this order compares as before every other one, which would put
// a selection anchored in it at the top of the document.

import { fragmentParagraphs, logicalLineSegments } from './line-segments.ts';
import { paragraphLinesFor } from './paragraph-lines.ts';
import { noteAreaSeparators } from './note-area-boxes.ts';
import { paragraphFragmentsOf, paragraphFragmentsOfBlocks } from './semantic-records.ts';
import type { BlockFragmentRecord, PageRecord, SemanticLayout } from './semantic-records.ts';
import { weakRefOf, type WeakRefOf } from '../store/package/weak-ref.ts';

// Memoized PER LAYOUT, which is sound because a published layout is immutable: a new revision
// is a new object. Without this every selection walk recomputed the order — and `lineOverlap`
// runs once per line, so `spansInSelection` on a large document recomputed a full-document
// scan thousands of times per keystroke. The toolbar reading formatting on every commit is
// what turned that into seconds.
interface BodyOrder {
  readonly order: string[];
  readonly index: Map<string, number>;
  /** The paragraphs of each page. A layout that keeps this order lists the same ones. */
  readonly pages: readonly PageParagraphs[];
  readonly spans: PageOrderSpans;
  /** The spans by the index of another story order, built on first use. */
  readonly otherSpans: WeakMap<ReadonlyMap<string, number>, PageOrderSpans>;
}

/** The paragraph ids of one body page. */
interface PageParagraphs {
  /** The paragraphs the page draws, in order. */
  readonly drawn: readonly string[];
  /**
   * Paragraphs that name a fragment of the page without drawing on it. A view that leaves out a
   * tracked paragraph mark, such as a deleted one (w:del, CT_TrackChange, ECMA-376 Part 1
   * §17.13.5.15), joins two paragraphs, and their fragments carry the name of the second one.
   * When a page ends at the join, that fragment draws the first paragraph only. It is still the
   * first fragment of the second one, which formatting reads.
   */
  readonly namedOnly: readonly string[];
}

const NONE: readonly string[] = [];

/**
 * Per position in `layout.pages`, the lowest and highest index of a paragraph on that body
 * page, with the paragraphs that only name a fragment there. A page with no indexed paragraph
 * has `low` Infinity and `high` -Infinity.
 *
 * A w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) can continue on later pages, so the values can
 * fall from one page to the next. `highBefore` is the highest index up to and including a page.
 * `lowAfter` is the lowest index from that page to the end. These two never fall, so they bound
 * the pages that can hold a range.
 */
export interface PageOrderSpans {
  readonly low: readonly number[];
  readonly high: readonly number[];
  readonly highBefore: readonly number[];
  readonly lowAfter: readonly number[];
}
const documentOrderCache = new WeakMap<SemanticLayout, BodyOrder>();
const everyStoryOrderCache = new WeakMap<SemanticLayout, string[]>();

/**
 * Paragraph ids on ONE page, in order, remembered on its immutable body fragments.
 *
 * Incremental layout hands an untouched page back as the same object, so a keystroke only
 * ever walks the lines of the page it landed on. The whole-document walk this replaces ran
 * on every commit — the order is rebuilt each revision because the layout object is new —
 * and at several hundred pages that walk cost more than the edit itself.
 */
// Footer completion can replace a page before its first order read. Body ownership
// lets that later read serve the retained page too, without retaining page geometry.
const pageParagraphsCache = new WeakMap<readonly BlockFragmentRecord[], PageParagraphs>();

/** @internal Caller proves both pages name the same paragraphs in the same logical order. */
export function carryPageOrder(from: PageRecord, to: PageRecord): void {
  const paragraphs = pageParagraphsCache.get(from.fragments);
  if (paragraphs) pageParagraphsCache.set(to.fragments, paragraphs);
}

function pageParagraphs(page: PageRecord): PageParagraphs {
  const cached = pageParagraphsCache.get(page.fragments);
  if (cached) return cached;
  const seen = new Set<string>();
  const order: string[] = [];
  let names: string[] | undefined;
  for (const fragment of paragraphFragmentsOf(page)) {
    // A single w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) needs only its id.
    // A synthetic unsupported block can have no line segments. Leave it and
    // merged paragraphs to the logical line walk.
    const first = fragment.lines[0]?.spans[0];
    if (!first?.unsupported && !isBlockLabel(first) && fragmentParagraphs(fragment).length === 1) {
      if (!seen.has(fragment.paragraphId)) {
        seen.add(fragment.paragraphId);
        order.push(fragment.paragraphId);
      }
      continue;
    }
    // From the LINES, not the fragment. A merged fragment is named after one paragraph and
    // carries several, and a paragraph missing from this order compares as before every
    // other one — which would put a selection anchored in it at the top of the document.
    for (const line of fragment.lines) {
      for (const segment of logicalLineSegments(line)) {
        if (seen.has(segment.paragraphId)) continue;
        seen.add(segment.paragraphId);
        order.push(segment.paragraphId);
      }
    }
    if (fragment.lines.length === 0 && !seen.has(fragment.paragraphId)) {
      seen.add(fragment.paragraphId);
      order.push(fragment.paragraphId);
    }
    if (!seen.has(fragment.paragraphId)) (names ??= []).push(fragment.paragraphId);
  }
  const paragraphs = {
    drawn: order,
    namedOnly: names?.filter((paragraphId) => !seen.has(paragraphId)) ?? NONE,
  };
  pageParagraphsCache.set(page.fragments, paragraphs);
  return paragraphs;
}

/**
 * The last order built, with the page orders it came from. A keystroke publishes a new layout
 * whose pages are the previous objects but the one it landed on, and that page usually lists
 * the same paragraphs; the order, and its index, then stand.
 */
let lastOrder: {
  /** Weakly: the order must not keep a closed document's layout alive. */
  readonly pages: WeakRefOf<readonly PageRecord[]>;
  readonly paragraphs: readonly PageParagraphs[];
  readonly body: BodyOrder;
} | null = null;

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return false;
  return true;
}

/** The previous order when `layout`'s pages list the same paragraphs, page by page. */
function carriedOrder(layout: SemanticLayout): BodyOrder | null {
  const last = lastOrder;
  const pages = last?.pages.deref();
  if (!last || !pages || pages.length !== layout.pages.length) return null;
  const paragraphs: PageParagraphs[] = [];
  for (const [index, page] of layout.pages.entries()) {
    const previous = last.paragraphs[index]!;
    if (page === pages[index]) {
      paragraphs.push(previous);
      continue;
    }
    const next = pageParagraphs(page);
    if (!sameIds(next.drawn, previous.drawn) || !sameIds(next.namedOnly, previous.namedOnly))
      return null;
    paragraphs.push(next);
  }
  lastOrder = { pages: weakRefOf(layout.pages), paragraphs, body: last.body };
  return last.body;
}

/** `place` gives the position of a drawn paragraph, and can add it to `index`. */
function pageSpansOf(
  pages: readonly PageParagraphs[],
  index: ReadonlyMap<string, number>,
  place = (paragraphId: string): number | undefined => index.get(paragraphId)
): PageOrderSpans {
  const low: number[] = [];
  const high: number[] = [];
  for (const { drawn } of pages) {
    let first = Infinity;
    let last = -Infinity;
    for (const paragraphId of drawn) {
      const at = place(paragraphId);
      if (at === undefined) continue;
      if (at < first) first = at;
      if (at > last) last = at;
    }
    low.push(first);
    high.push(last);
  }
  const highBefore: number[] = [];
  let reached = -Infinity;
  for (const [page, { namedOnly }] of pages.entries()) {
    // After every drawn paragraph has its position: the name belongs to a later page.
    for (const paragraphId of namedOnly) {
      const at = index.get(paragraphId);
      if (at === undefined) continue;
      low[page] = Math.min(low[page]!, at);
      high[page] = Math.max(high[page]!, at);
    }
    highBefore.push((reached = Math.max(reached, high[page]!)));
  }
  const lowAfter = [...low];
  for (let page = low.length - 2; page >= 0; page -= 1)
    lowAfter[page] = Math.min(low[page]!, lowAfter[page + 1]!);
  return { low, high, highBefore, lowAfter };
}

/**
 * {@link PageOrderSpans} of the body pages by `index`. The display order collects its own
 * spans while it is composed, so a range read visits no page to find the ones it needs.
 */
export function pageOrderSpans(
  layout: SemanticLayout,
  index: ReadonlyMap<string, number>
): PageOrderSpans {
  const body = bodyOrder(layout);
  if (index === body.index) return body.spans;
  let spans = body.otherSpans.get(index);
  if (!spans) {
    spans = pageSpansOf(body.pages, index);
    body.otherSpans.set(index, spans);
  }
  return spans;
}

function bodyOrder(layout: SemanticLayout): BodyOrder {
  const cached = documentOrderCache.get(layout);
  if (cached) return cached;
  const carried = carriedOrder(layout);
  if (carried) {
    documentOrderCache.set(layout, carried);
    return carried;
  }
  // Use the position index to deduplicate w:p (CT_P, ECMA-376 Part 1
  // §17.3.1.22). After a split, review ranges need this same index.
  const index = new Map<string, number>();
  const order: string[] = [];
  const pages = layout.pages.map(pageParagraphs);
  const spans = pageSpansOf(pages, index, (paragraphId) => {
    // Deduplicated ACROSS pages as well as within one: a paragraph split by a page break
    // is ordered where it starts.
    let at = index.get(paragraphId);
    if (at === undefined) {
      at = order.length;
      index.set(paragraphId, at);
      order.push(paragraphId);
    }
    return at;
  });
  orderIndexes.set(order, index);
  const body: BodyOrder = {
    order,
    index,
    pages,
    spans,
    otherSpans: new WeakMap(),
  };
  documentOrderCache.set(layout, body);
  lastOrder = { pages: weakRefOf(layout.pages), paragraphs: pages, body };
  return body;
}

// Reuse the body index for w:p (CT_P, ECMA-376 Part 1 §17.3.1.22).
// Other immutable story orders get their own positions on first use.
const orderIndexes = new WeakMap<readonly string[], Map<string, number>>();

export function indexPositions(order: readonly string[]): ReadonlyMap<string, number> {
  let index = orderIndexes.get(order);
  if (!index) {
    index = new Map();
    order.forEach((id, at) => {
      if (!index!.has(id)) index!.set(id, at);
    });
    orderIndexes.set(order, index);
  }
  return index;
}

/** The same result as indexOf, shared by every reader of this immutable order. */
export function paragraphIndexIn(order: readonly string[], id: string): number {
  return order.length <= 1 ? order.indexOf(id) : (indexPositions(order).get(id) ?? -1);
}

/** Paragraph ids in document order, deduplicated across fragments. */
export function documentOrder(layout: SemanticLayout): string[] {
  return bodyOrder(layout).order;
}

/** Document-order position by paragraph id, for O(1) ordering checks. */
export function documentOrderIndex(layout: SemanticLayout): Map<string, number> {
  return bodyOrder(layout).index;
}

/** An already located w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) may belong
 * to another story. Confirm body membership against the same logical
 * page order used above. A miss still needs the full scoped order. */
export function knownBodyParagraph(layout: SemanticLayout, id: string): boolean {
  const cached = documentOrderCache.get(layout);
  if (cached) return cached.index.has(id);
  const route = paragraphLinesFor(layout, id)[0]?.pageIndex;
  const page = route === undefined ? undefined : layout.pages[route];
  return !!page && pageParagraphs(page).drawn.includes(id);
}

/**
 * Paragraph ids of EVERY story the layout paints, in the order they sit on the page.
 *
 * Body, then each page's header and footer, then its note areas — per page, so a story's own
 * paragraphs stay adjacent and in reading order. That is all any caller needs: a selection
 * cannot span two stories (the engine refuses one), so only the order WITHIN a story is ever
 * compared, and this gets that right for all of them at once.
 *
 * What a caller passes when it has no story in hand — `selectionRects` and
 * `spansInSelection` both REQUIRE an order rather than defaulting to one, deliberately.
 * {@link documentOrder} is the body alone, and
 * using it as a default is what let selection reads silently answer about the wrong story —
 * two paragraphs selected in a header both ranked -1, the walk gave up, and the run properties
 * came back short. A caller that DOES know its story should still pass that story's order:
 * it is smaller, and it cannot match a paragraph the caret is not among.
 */
export function everyStoryOrder(layout: SemanticLayout): string[] {
  const cached = everyStoryOrderCache.get(layout);
  if (cached) return cached;
  const seen = new Set<string>();
  const order: string[] = [];
  const take = (blocks: readonly BlockFragmentRecord[]): void => {
    for (const fragment of paragraphFragmentsOfBlocks(blocks)) {
      for (const line of fragment.lines) {
        for (const segment of logicalLineSegments(line)) {
          if (seen.has(segment.paragraphId)) continue;
          seen.add(segment.paragraphId);
          order.push(segment.paragraphId);
        }
      }
      // A paragraph with no lines still has a position; without this it compares as before
      // every other one, which puts a selection anchored in it at the top of its story.
      if (fragment.lines.length === 0 && !seen.has(fragment.paragraphId)) {
        seen.add(fragment.paragraphId);
        order.push(fragment.paragraphId);
      }
    }
  };
  for (const page of layout.pages) {
    // The body first, through the same page-level memo the body-only order uses.
    for (const paragraphId of pageParagraphs(page).drawn) {
      if (seen.has(paragraphId)) continue;
      seen.add(paragraphId);
      order.push(paragraphId);
    }
    for (const story of [page.header, page.footer]) {
      if (story) take(story.fragments);
    }
    for (const area of [page.footnotes, page.endnotes]) {
      if (!area) continue;
      for (const separator of noteAreaSeparators(area)) take(separator.fragments);
      for (const note of area.notes) take(note.fragments);
    }
  }
  everyStoryOrderCache.set(layout, order);
  return order;
}
