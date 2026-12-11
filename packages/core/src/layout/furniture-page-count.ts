// Header and footer heights under the document's page count.
//
// A NUMPAGES field (ECMA-376 Part 1, 17.16.5.42) in a header (`w:hdr`, 17.10.4) or footer
// (`w:ftr`, 17.10.3) shows the document's page count, and a longer count can wrap the story
// onto one more line. The body's content box leaves room for the story's height on each page.
// The first pass does not know the count, so its stories use their saved field results. When
// the count that pass finds gives a story another height, the document lays out once more
// with that count. The count of the second pass is final, also when it differs again.

import { storyNeedsPageFields } from './field-page-furniture.ts';
import type { HeaderFooterStoryLayout } from './hf-layout.ts';
import type { PageFurniture } from './page-furniture-insets.ts';
import type { SemanticLayout } from './semantic-records.ts';

const HEIGHT_TOLERANCE_PT = 0.01;

/** The page furniture of a pass that knows the document's page count. */
export interface CountedPageFurniture extends PageFurniture {
  /** The page count a first pass found; the stories' page fields show it. */
  readonly pageCount?: number;
}

/** The furniture fingerprint part that names the page count a pass sized its stories under. */
export function pageCountToken(furniture: PageFurniture): string {
  const count = (furniture as CountedPageFurniture).pageCount;
  return count === undefined ? '' : `pc:${count};`;
}

/** `furniture` for a pass that lays out its stories under `pageCount`. */
export function withFurniturePageCount<Furniture extends PageFurniture>(
  furniture: Furniture | undefined,
  pageCount: number | undefined
): Furniture | undefined {
  return furniture && pageCount !== undefined ? { ...furniture, pageCount } : furniture;
}

/** Whether a story's height can follow the page count: section counts and parity stay out. */
function followsPageCount(story: HeaderFooterStoryLayout): boolean {
  const needs = story.pageFieldNeeds;
  return needs.hasNumPages && !needs.hasSectionPages && needs.hasPageParity !== true;
}

/** The height `story` reserves on the page that shows `pageNumber`. */
export function furnitureStoryHeight(
  story: HeaderFooterStoryLayout,
  pageNumber: number,
  pageCount: number | undefined
): number {
  if (pageCount === undefined || !followsPageCount(story)) return story.flowHeight;
  return story.withPageContext({ pageNumber, pageCount }).flowHeight;
}

/** Whether the height of `story` on a page can depend on that page's number. */
export function furnitureHeightFollowsPage(
  story: HeaderFooterStoryLayout | undefined,
  pageCount: number | undefined
): boolean {
  return (
    pageCount !== undefined &&
    story !== undefined &&
    followsPageCount(story) &&
    storyNeedsPageFields(story.pageFieldNeeds) &&
    story.pageFieldNeeds.hasPage
  );
}

/**
 * Whether a header or footer of `layout` takes another height under the page count it found
 * than the height its pass reserved for it.
 */
export function furnitureMovesUnderPageCount(
  layout: SemanticLayout,
  furniture: CountedPageFurniture | undefined
): boolean {
  if (!furniture || furniture.pageCount !== undefined) return false;
  const count = layout.pages.length;
  for (const page of layout.pages) {
    const pageNumber = page.pageFieldSource?.pageNumber ?? page.index + 1;
    for (const record of [page.header, page.footer]) {
      if (!record) continue;
      const stories = record.kind === 'header' ? furniture.headers : furniture.footers;
      const story = stories.get(record.variant);
      if (!story || !followsPageCount(story)) continue;
      const reserved = story.flowHeight;
      if (Math.abs(furnitureStoryHeight(story, pageNumber, count) - reserved) > HEIGHT_TOLERANCE_PT)
        return true;
    }
  }
  return false;
}
