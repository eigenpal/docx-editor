import { withContinuedSectionContent } from './continued-section-origin.ts';
import { finalizePageFieldProjection, withPageFieldSources } from './field-projection.ts';
import { remapPage } from './hf-layout.ts';
import type { LayoutSteps } from './layout-steps.ts';
import type { SectionLayoutResult } from './multi-section-layout.ts';
import type { PageRecord } from './semantic-records.ts';
import { SHEET_GUTTER_PT } from './section-page-furniture.ts';

/**
 * Re-report a section pass's completed pages as the document's: the sheets before the section,
 * then the section's pages so far, numbered and stacked as the final publish places them. A
 * host puts a paused pass back with `snapshotLayoutSession`, which covers the section sessions.
 *
 * A continuous section (`w:type`, `CT_SectType`, ECMA-376 §17.6.22, with the `ST_SectionMark`
 * value `continuous`, §17.18.77) that `continues` starts on the sheet the previous section
 * ended. Its local page 0 is not a sheet of its own: its content joins the last sheet of
 * `before`, as the final publish merges it, and its later pages stack below that sheet.
 * `displayedStart` is then the running number of that host sheet.
 */
export function* sectionProgress(
  steps: LayoutSteps<SectionLayoutResult>,
  sheets: readonly PageRecord[],
  continues: boolean,
  sheetY: number,
  displayedStart: number,
  format: string | undefined,
  revision: number
): LayoutSteps<SectionLayoutResult> {
  // The caller appends sheets only after this iterator finishes. An interim
  // publish below takes its own copy. A retained section needs no copy.
  const host = continues ? sheets[sheets.length - 1] : undefined;
  const before = host ? sheets.slice(0, -1) : sheets;
  // Each completed page publishes once, here, without the shared publish memo: the final
  // publish knows the section's page count and must find the memo as the last pass left it.
  // The host merge does use its memo, which keeps a few entries per host, so an interim merge
  // here does not push out the one the final publish looks up.
  const published: PageRecord[] = [];
  const sources: PageRecord[] = [];
  let y = sheetY;
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
    const partial = next.value?.pages;
    if (!partial) {
      yield undefined;
      continue;
    }
    let from = 0;
    while (from < sources.length && from < partial.length && sources[from] === partial[from]) {
      from += 1;
    }
    if (from === partial.length && from === sources.length) {
      yield undefined;
      continue;
    }
    published.length = from;
    sources.length = from;
    // The first new sheet starts at `sheetY`: after the host sheet when the section continues.
    const last = from > (host ? 1 : 0) ? published[from - 1] : undefined;
    y = last ? last.box.y + last.box.height + SHEET_GUTTER_PT : sheetY;
    for (let offset = from; offset < partial.length; offset += 1) {
      const page = partial[offset]!;
      if (host && offset === 0) {
        // The host keeps its index, box, furniture, and page number; it gains this content.
        published.push(withContinuedSectionContent(host, page));
        sources.push(page);
        continue;
      }
      const remapped = remapPage(page, before.length + offset, y);
      const sheet = withPageFieldSources(
        [remapped],
        displayedStart + offset,
        partial.length,
        format
      )[0]!;
      published.push(sheet);
      sources.push(page);
      y = sheet.box.y + sheet.box.height + SHEET_GUTTER_PT;
    }
    yield {
      pages: [...before, ...published],
      finalize: (pages) => finalizePageFieldProjection({ revision, pages }),
      ...(next.value?.screenReady ? { screenReady: true } : {}),
    };
  }
}
