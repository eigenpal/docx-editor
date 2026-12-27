// Header and footer heights under the document's page count.
//
// NUMPAGES (ECMA-376 Part 1 §17.16.5.42) can wrap a header or footer onto another
// line (w:hdr and w:ftr, CT_HdrFtr, §§17.10.4 and 17.10.3). The body reserves
// space for that line beyond w:pgMar (CT_PageMar, §17.6.11). Always measure the
// saved result first. At a digit boundary, both nine pages with a short footer
// and ten with a tall footer can fit the same text. Starting with the previous
// count would make the answer depend on the edit history.

import { createLayoutSession, type LayoutSession } from './layout-session.ts';
import { carryCharacterHeaderPages } from './character-header-pages.ts';
import { storyNeedsPageFields } from './field-page-furniture.ts';
import type { HeaderFooterStoryLayout } from './hf-layout.ts';
import type { LayoutSteps } from './layout-steps.ts';
import type { PageFurniture } from './page-furniture-insets.ts';
import type { SemanticLayoutOptions } from './semantic-layout-options.ts';
import type { SemanticLayout } from './semantic-records.ts';

const HEIGHT_TOLERANCE_PT = 0.01;
// Only documents that needed a second pass retain a separate first-pass cache.
// The caller's session always holds the final geometry and checkpoints.
const firstPassSessions = new WeakMap<LayoutSession, LayoutSession>();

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

/** Reuse the uncounted pass independently of the pages that the editor displays. */
function firstFurniturePass<Options extends SemanticLayoutOptions>(options: Options): Options {
  if (
    !options.session ||
    options.furniturePageCount !== undefined ||
    options.bodyBlockLimit !== undefined
  )
    return options;
  const session = firstPassSessions.get(options.session);
  return session ? { ...options, session } : options;
}

/** Request at most one more pass, using the caller's session for the final pages. */
function recountedFurniture<Options extends SemanticLayoutOptions>(
  layout: SemanticLayout,
  furniture: CountedPageFurniture | undefined,
  options: Options
): Options | undefined {
  if (options.bodyBlockLimit !== undefined) return undefined;
  const { session } = options;
  if (furnitureMovesUnderPageCount(layout, furniture)) {
    if (session && !firstPassSessions.has(session))
      firstPassSessions.set(session, createLayoutSession());
    return { ...options, furniturePageCount: layout.pages.length };
  }
  // When the footer fits again, refresh the final session once at the original
  // margins. Its checkpoints still describe the taller footer.
  if (session && firstPassSessions.delete(session)) return options;
  return undefined;
}

/** The session of the uncounted pass, for a snapshot of `session`; the answer puts it back. */
export function saveFirstPassSession(
  session: LayoutSession,
  snapshot: (session: LayoutSession) => () => void
): () => void {
  const first = firstPassSessions.get(session);
  const restore = first && snapshot(first);
  return () => {
    if (first) firstPassSessions.set(session, first);
    else firstPassSessions.delete(session);
    restore?.();
  };
}

/**
 * Lay the document out with `run`, and once more when a NUMPAGES field that shows the count
 * found moves a header or footer. `run` includes the whole footnote reserve search. A round of
 * that search holds only some of the pages, and a reserve for a w:footnoteReference
 * (CT_FtnEdnRef, §17.11.14) must be decided under the margins of the final pages.
 */
export function* withCountedFurniture<Options extends SemanticLayoutOptions>(
  options: Options,
  furniture: CountedPageFurniture | undefined,
  run: (options: Options) => LayoutSteps<SemanticLayout>
): LayoutSteps<SemanticLayout> {
  // A host asks a pass to end early once. The second run then ends early too.
  let ending = false;
  function* relay(steps: LayoutSteps<SemanticLayout>): LayoutSteps<SemanticLayout> {
    for (let next = steps.next(); ; next = steps.next()) {
      if (next.done) return next.value;
      const wrapUp = next.value?.wrapUp;
      if (!next.value || !wrapUp) {
        yield next.value;
        continue;
      }
      if (ending) wrapUp();
      yield {
        ...next.value,
        wrapUp: () => {
          ending = true;
          wrapUp();
        },
      };
    }
  }
  const published = yield* relay(run(firstFurniturePass(options)));
  const recounted = recountedFurniture(published, furniture, options);
  return recounted ? yield* relay(run(recounted)) : published;
}
