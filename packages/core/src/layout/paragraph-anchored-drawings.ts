// Which floating drawings one paragraph anchors, across the pages of a published layout.
//
// A wp:anchor (CT_Anchor, ECMA-376 Part 1 §20.4.2.3) inside a w:drawing (CT_Drawing, §17.3.3.9)
// is published on its page, away from the lines of its w:p (CT_P, §17.3.1.22), and it can move
// to a later page. So the pages that draw the paragraph cannot answer for the drawing.

import { paragraphHasNoDrawing } from './drawing-paragraph-change.ts';
import { paragraphLinesFor } from './paragraph-lines.ts';
import { paragraphFragmentsOnPage, placedParagraph } from './story-fragments.ts';
import type { AnchoredDrawingRecord, SemanticLayout } from './semantic-records.ts';

type Drawings = readonly AnchoredDrawingRecord[];

const NONE: Drawings = Object.freeze([]);
const byParagraph = new WeakMap<SemanticLayout, ReadonlyMap<string, Drawings>>();
/** The last paragraph proven to anchor nothing. One caret move asks about it several times. */
const lastWithout = new WeakMap<SemanticLayout, string>();

/**
 * True when placement proves that this layout publishes no floating drawing for the paragraph.
 *
 * Asks the node each fragment was PLACED from, never the current document. A removed paragraph
 * mark (w:del in w:rPr, CT_ParaRPr, §§17.13.5.15 and 17.3.1.29) or a hidden one lays several
 * paragraphs out as one and publishes their drawings under the surviving paragraph, whose own
 * node then holds none. Placement keeps no proof for a joined paragraph, a table cell, or a
 * header, so each of those takes the index.
 */
function placedWithoutDrawing(layout: SemanticLayout, paragraphId: string): boolean {
  if (lastWithout.get(layout) === paragraphId) return true;
  let proven = false;
  let read = -1;
  for (const { pageIndex } of paragraphLinesFor(layout, paragraphId)) {
    if (pageIndex === read) continue;
    read = pageIndex;
    const page = layout.pages[pageIndex];
    if (page?.index !== pageIndex) return false;
    for (const fragment of paragraphFragmentsOnPage(page)) {
      if (fragment.paragraphId !== paragraphId) continue;
      const node = placedParagraph(fragment);
      if (!node || !paragraphHasNoDrawing(node)) return false;
      proven = true;
    }
  }
  if (proven) lastWithout.set(layout, paragraphId);
  return proven;
}

/** Every page's drawings by anchor paragraph: body, header, then footer, in page order. */
function indexOf(layout: SemanticLayout): ReadonlyMap<string, Drawings> {
  const index = new Map<string, AnchoredDrawingRecord[]>();
  // Pages can share one w:hdr or w:ftr (CT_HdrFtr, §§17.10.4 and 17.10.3) story.
  const added = new Set<Drawings>();
  for (const page of layout.pages) {
    for (const story of [page, page.header, page.footer]) {
      const drawings = story?.anchoredDrawings;
      if (!drawings || added.has(drawings)) continue;
      added.add(drawings);
      for (const drawing of drawings) {
        const known = index.get(drawing.anchorParagraphId);
        if (known) known.push(drawing);
        else index.set(drawing.anchorParagraphId, [drawing]);
      }
    }
  }
  return index;
}

/**
 * The floating drawings that `layout` publishes under one paragraph, in page order.
 *
 * Most carets sit in body text without a drawing, and those read only the pages that draw the
 * paragraph. Any other paragraph visits each page once per layout.
 */
export function anchoredDrawingsOfParagraph(layout: SemanticLayout, paragraphId: string): Drawings {
  let index = byParagraph.get(layout);
  if (!index) {
    if (placedWithoutDrawing(layout, paragraphId)) return NONE;
    byParagraph.set(layout, (index = indexOf(layout)));
  }
  return index.get(paragraphId) ?? NONE;
}
