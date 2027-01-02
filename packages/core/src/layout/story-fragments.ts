// Which fragments a page draws, across every story on it.
//
// Its own module because `semantic-records.ts` is at its line cap and this is a distinct
// question: that file defines the RECORDS a layout publishes, and this answers where to look
// for one when the caret could be in any story.

import { paragraphFragmentsOf, paragraphFragmentsOfBlocks } from './semantic-records.ts';
import type { LayoutBox, PageRecord, ParagraphFragmentRecord } from './semantic-records.ts';

/**
 * Every paragraph fragment a page DRAWS, in any story.
 *
 * `page.fragments` is the body's alone. A header, a footer and each note hang their own
 * fragments off the page beside it, and a caret can be in any of them — so a walk that stops
 * at the body answers "this paragraph is not laid out" for a paragraph the user is looking at.
 *
 * BEWARE what these records carry. The fragments are attached unmodified, so a header's
 * positions are relative to its own story box and a note's to its note area, and one header
 * story object is attached to every page it applies to. This is the right walk for identity
 * questions — which fragment draws this paragraph, what marker does it have — and the wrong
 * one for geometry, until the caller also carries the story's own box.
 *
 * Memoized per page, like {@link paragraphFragmentsOfBlocks} is per blocks array. Page records
 * are identity-stable across incremental passes, and `markerOf` calls this once per touched
 * paragraph: rebuilding the array per call made a select-all indent quadratic with a bigger
 * constant than the body-only walk it replaced.
 */
const storyFragmentMemos = new WeakMap<PageRecord, ParagraphFragmentRecord[]>();

export function paragraphFragmentsOnPage(page: PageRecord): ParagraphFragmentRecord[] {
  const cached = storyFragmentMemos.get(page);
  if (cached) return cached;
  const found = [...paragraphFragmentsOf(page)];
  for (const story of [page.header, page.footer]) {
    if (story) found.push(...paragraphFragmentsOfBlocks(story.fragments));
  }
  for (const area of [page.footnotes, page.endnotes]) {
    if (!area) continue;
    for (const note of area.notes) found.push(...paragraphFragmentsOfBlocks(note.fragments));
  }
  storyFragmentMemos.set(page, found);
  return found;
}

/**
 * The box that the lines of `paragraphFragmentsOnPage(page)[index]` are measured from, when a
 * header, footer or note draws that fragment (w:hdr and w:ftr, CT_HdrFtr, ECMA-376 Part 1
 * §17.10.4 and §17.10.3; w:footnote and w:endnote, CT_FtnEdn, §17.11.10 and §17.11.2).
 * Undefined for a body fragment, which reads no other story.
 *
 * The place in the list answers this, never an id: two stories can hold the same id.
 */
export function storyBoxOfFragment(page: PageRecord, index: number): LayoutBox | undefined {
  let rest = index - paragraphFragmentsOf(page).length;
  if (rest < 0) return undefined;
  for (const story of [page.header, page.footer]) {
    if (!story) continue;
    rest -= paragraphFragmentsOfBlocks(story.fragments).length;
    if (rest < 0) return story.box;
  }
  for (const area of [page.footnotes, page.endnotes]) {
    if (!area) continue;
    for (const note of area.notes) {
      rest -= paragraphFragmentsOfBlocks(note.fragments).length;
      if (rest < 0) return note.box;
    }
  }
  return undefined;
}

// Body line placement assigns the same w:p (CT_P, ECMA-376 Part 1
// §17.3.1.22) to the line, its spans and its inline drawings. A merged
// paragraph can remap them. Keep this fact only for the exact fragment
// that placement published, never for a copy with different lines.
// The value is whether placement found no floating drawing anchor. Store the
// answer, never the paragraph node: a caller can keep a layout after its
// document is released, and a node here would keep the document's content.
const ordinary = new WeakMap<ParagraphFragmentRecord, boolean>();

/**
 * @internal Only body line placement can prove that every line, span, and inline
 * drawing names the enclosing paragraph. Never carry the proof to a copy. `anchorsNothing` is
 * true only when the paragraph gave this layout no wp:anchor (CT_Anchor, §20.4.2.3) to publish.
 */
export function rememberSingleOwner(
  fragment: ParagraphFragmentRecord,
  anchorsNothing = false
): void {
  ordinary.set(fragment, anchorsNothing);
}

/**
 * True only for an original body fragment, not joined with other paragraphs, whose paragraph
 * published no floating drawing. False means unknown.
 */
export function placedWithoutAnchors(fragment: ParagraphFragmentRecord): boolean {
  return ordinary.get(fragment) === true;
}

/** True only for an original body fragment with proven paragraph ownership. */
export function hasSingleOwner(fragment: ParagraphFragmentRecord): boolean {
  return ordinary.has(fragment);
}

/**
 * Every w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) named by a fragment, line, span or drawing.
 *
 * A superset of the paragraphs the page draws. A read for a paragraph the page never names,
 * such as the one Enter just created, then skips the page in one lookup. Without it, each new
 * paragraph walked every line of every page before the caret could be placed.
 */
const namedParagraphsCache = new WeakMap<PageRecord, ReadonlySet<string>>();

/** @internal Caller proves that all fragments and lines name the same paragraphs on this page. */
export function carryPageParagraphNames(from: PageRecord, to: PageRecord): void {
  const named = namedParagraphsCache.get(from);
  if (named) namedParagraphsCache.set(to, named);
}

export function pageNamedParagraphs(page: PageRecord): ReadonlySet<string> {
  const cached = namedParagraphsCache.get(page);
  if (cached) return cached;
  const named = new Set<string>();
  for (const fragment of paragraphFragmentsOnPage(page)) {
    const own = fragment.paragraphId;
    named.add(own);
    if (hasSingleOwner(fragment)) continue;
    // Almost every line and span names the paragraph of its fragment. A page of table cells
    // has thousands, so compare first and add only another paragraph.
    for (const line of fragment.lines ?? []) {
      if (line.range.paragraphId !== own) named.add(line.range.paragraphId);
      for (const span of line.spans)
        if (span.range.paragraphId !== own) named.add(span.range.paragraphId);
      if (line.drawings)
        for (const drawing of line.drawings)
          if (drawing.paragraphId !== own) named.add(drawing.paragraphId);
    }
  }
  namedParagraphsCache.set(page, named);
  return named;
}

/** Use a known absence without reading deferred rows just to populate the cache. */
export function pageMayNameParagraph(page: PageRecord, id: string): boolean {
  return namedParagraphsCache.get(page)?.has(id) ?? true;
}
