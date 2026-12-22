// Which floating drawings one paragraph anchors, across the pages of a published layout.
//
// A wp:anchor (CT_Anchor, ECMA-376 Part 1 §20.4.2.3) inside a w:drawing (CT_Drawing, §17.3.3.9)
// is published on its page, away from the lines of its w:p (CT_P, §17.3.1.22), and it can move
// to a later page. So the pages that draw the paragraph cannot answer for the drawing.

import { paragraphLinesFor } from './paragraph-lines.ts';
import { paragraphFragmentsOnPage, placedWithoutAnchors } from './story-fragments.ts';
import type { AnchoredDrawingRecord, PageRecord, SemanticLayout } from './semantic-records.ts';

/** Drawings by anchor paragraph for the first `next` pages of one layout. */
interface Index {
  readonly byParagraph: Map<string, AnchoredDrawingRecord[]>;
  next: number;
}
const indexes = new WeakMap<SemanticLayout, Index>();
/** The last paragraph proven to anchor nothing. One caret move asks about it several times. */
const lastWithout = new WeakMap<SemanticLayout, string>();

/**
 * `null` when placement proves that this layout publishes no floating drawing for the paragraph.
 * Otherwise the pages it read to find out, by index, so this read does not visit them again.
 *
 * Asks what placement recorded for each fragment, never the current document. Placement records
 * the same anchor list that it publishes from, so a paragraph without anchors has no drawing in
 * this layout. A hidden drawing is still an anchor, and stays unproven. Layout can place
 * several paragraphs as one and publish their drawings under the surviving paragraph, whose own
 * node then holds none. A hidden paragraph mark does that. So does a revision view that leaves out
 * a tracked mark (CT_TrackChange in the w:rPr of the mark, CT_ParaRPr, §17.3.1.29): the proposed
 * view for w:del and w:moveFrom (§§17.13.5.15 and 17.13.5.21), and the original view for w:ins and
 * w:moveTo (§§17.13.5.20 and 17.13.5.26). Placement keeps no proof for a joined paragraph, a table
 * cell, or a header, so each of those takes the index.
 */
function openPages(layout: SemanticLayout, paragraphId: string): Map<number, PageRecord> | null {
  if (lastWithout.get(layout) === paragraphId) return null;
  const held = new Map<number, PageRecord>();
  for (const { pageIndex } of paragraphLinesFor(layout, paragraphId)) {
    if (held.has(pageIndex)) continue;
    const page = layout.pages[pageIndex];
    if (!page) return held;
    held.set(pageIndex, page);
    // A line can carry a paragraph that joined another one and has no fragment of its own.
    let named = false;
    for (const fragment of paragraphFragmentsOnPage(page)) {
      if (fragment.paragraphId !== paragraphId) continue;
      if (!placedWithoutAnchors(fragment)) return held;
      named = true;
    }
    if (!named) return held;
  }
  if (held.size === 0) return held;
  lastWithout.set(layout, paragraphId);
  return null;
}

/** Adds the next page's drawings: body, header, then footer. `held` has pages already read. */
function indexNextPage(
  layout: SemanticLayout,
  index: Index,
  held: ReadonlyMap<number, PageRecord> | undefined
): void {
  const at = index.next++;
  const page = held?.get(at) ?? layout.pages[at]!;
  for (const story of [page, page.header, page.footer])
    for (const drawing of story?.anchoredDrawings ?? []) {
      const known = index.byParagraph.get(drawing.anchorParagraphId);
      if (known) known.push(drawing);
      else index.byParagraph.set(drawing.anchorParagraphId, [drawing]);
    }
}

/**
 * The floating drawings that `layout` publishes under one paragraph, in page order.
 *
 * Page visits of one read, for a layout of N pages:
 *
 * - Body text without a drawing: the pages that draw the paragraph. A repeated read visits none.
 * - Any other paragraph: page 1 through the page of the drawing that the caller takes, or all N
 *   when no drawing fits. In the one case below, also the page that starts the paragraph. The
 *   index keeps its place, so later reads visit only the pages after it, and a paragraph whose
 *   drawing it already holds visits none.
 * - The proof and the index share the paragraph's own pages, so one read visits a page once. A
 *   later read for a paragraph that the index does not hold yet can visit an own page again: the
 *   proof needs its fragments after the index passed it.
 *
 * Compared with a search from page 1 that stops at the same drawing, a read visits at most one
 * page more, and only the read that starts the index can. It does so when the drawing is on a page
 * before the first page that draws the paragraph, whatever the cause. Joined paragraphs, as in
 * `openPages`, are one cause. The proof fails on that later page and visits no other, and the
 * index stops before it. An index that has started saves at least one page, which covers this
 * visit. So the extra visit occurs at most once per layout, and can occur again after a new layout.
 */
export function* anchoredDrawingsOfParagraph(
  layout: SemanticLayout,
  paragraphId: string
): Generator<AnchoredDrawingRecord, void> {
  let index = indexes.get(layout);
  let held: ReadonlyMap<number, PageRecord> | undefined;
  if (!index || (index.next < layout.pages.length && !index.byParagraph.has(paragraphId))) {
    const open = openPages(layout, paragraphId);
    if (open === null) return;
    held = open;
  }
  if (!index) indexes.set(layout, (index = { byParagraph: new Map(), next: 0 }));
  for (let at = 0; ; at += 1) {
    while (at >= (index.byParagraph.get(paragraphId)?.length ?? 0)) {
      if (index.next >= layout.pages.length) return;
      indexNextPage(layout, index, held);
    }
    yield index.byParagraph.get(paragraphId)![at]!;
  }
}
