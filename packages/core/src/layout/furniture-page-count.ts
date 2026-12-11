// Header and footer heights under the document's page count.
//
// A NUMPAGES field (ECMA-376 Part 1, 17.16.5.42) in a header (`w:hdr`, 17.10.4) or footer
// (`w:ftr`, 17.10.3) shows the document's page count, and a longer count can wrap the story
// onto one more line. The body's content box leaves room for the story's height on each page.
// The first pass does not know the count, so its stories use their saved field results. When
// the count that pass finds gives a story another height, the document lays out once more
// with that count. The count of the second pass is final, also when it differs again.
// A layout session remembers the count of its last pass, so the next pass starts from it and
// lays out again only when its own count gives a story another height.

import { carryCharacterHeaderPages } from './character-header-pages.ts';
import { storyNeedsPageFields } from './field-page-furniture.ts';
import type { HeaderFooterStoryLayout } from './hf-layout.ts';
import type { PageFurniture } from './page-furniture-insets.ts';
import type { SemanticLayoutOptions } from './semantic-layout-options.ts';
import type { SemanticLayout } from './semantic-records.ts';

const HEIGHT_TOLERANCE_PT = 0.01;
const sessionCounts = new WeakMap<object, number>();

/** The page count the last pass of `session` sized its stories under. */
export function rememberedFurniturePageCount(session: object | undefined): number | undefined {
  return session ? sessionCounts.get(session) : undefined;
}

/** Records the page count a pass of `session` sized its stories under. */
export function rememberFurniturePageCount(
  session: object | undefined,
  pageCount: number | undefined
): void {
  if (!session) return;
  if (pageCount === undefined) sessionCounts.delete(session);
  else sessionCounts.set(session, pageCount);
}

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
  if (!furniture || pageCount === undefined) return furniture;
  const counted = { ...furniture, pageCount };
  carryCharacterHeaderPages(furniture, counted);
  return counted;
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
 * than the height its pass reserved for it under the pass's own count.
 */
export function furnitureMovesUnderPageCount(
  layout: SemanticLayout,
  furniture: CountedPageFurniture | undefined
): boolean {
  const count = layout.pages.length;
  if (!furniture || furniture.pageCount === count) return false;
  for (const page of layout.pages) {
    const pageNumber = page.pageFieldSource?.pageNumber ?? page.index + 1;
    for (const record of [page.header, page.footer]) {
      if (!record) continue;
      const stories = record.kind === 'header' ? furniture.headers : furniture.footers;
      const story = stories.get(record.variant);
      if (!story || !followsPageCount(story)) continue;
      const reserved = furnitureStoryHeight(story, pageNumber, furniture.pageCount);
      if (Math.abs(furnitureStoryHeight(story, pageNumber, count) - reserved) > HEIGHT_TOLERANCE_PT)
        return true;
    }
  }
  return false;
}

/** `options` that start a full pass from the page count its session remembers. */
export function seededFurnitureCount(options: SemanticLayoutOptions): SemanticLayoutOptions {
  if (options.furniturePageCount !== undefined || options.bodyBlockLimit !== undefined)
    return options;
  const furniturePageCount = rememberedFurniturePageCount(options.session);
  return furniturePageCount === undefined ? options : { ...options, furniturePageCount };
}

/**
 * The options of one more pass when the page count of `layout` gives a header or footer
 * another height, else undefined. A full pass records the count it keeps in its session.
 */
export function recountedFurniture(
  layout: SemanticLayout,
  furniture: CountedPageFurniture | undefined,
  options: SemanticLayoutOptions,
  recount: boolean
): SemanticLayoutOptions | undefined {
  if (options.bodyBlockLimit !== undefined) return undefined;
  if (recount && furnitureMovesUnderPageCount(layout, furniture))
    return { ...options, furniturePageCount: layout.pages.length };
  rememberFurniturePageCount(options.session, options.furniturePageCount);
  return undefined;
}
