// A table of contents with no cached result (TOC field, ECMA-376 Part 1, 17.16.5.68): the
// begin, separate, and end `w:fldChar` (`CT_FldChar`, 17.16.18) with nothing between them.
// Layout keeps one line for it, and paint draws a placeholder box there that takes no caret.
// So the label tab, which shows for the caret's TOC, also shows while the pointer is on the
// region, and a caret in the heading of its gallery content control (`w:sdt`, 17.5.2.29, with
// `w:docPartObj`, 17.5.2.13) counts as in the TOC.

import { emptyTocPlaceholderParagraphIds } from '@docx-editor.dev/core/layout';
import { detectBodyTocs, type DetectedToc, type OoxmlPart } from '@docx-editor.dev/core/store';
import { tocControlId, tocOwningParagraph } from './surface-toc-ranges.ts';

const controlIdsByPart = new WeakMap<OoxmlPart, ReadonlySet<string>>();

/** The label tab control ids of the TOCs that have no cached result. */
export function emptyTocControlIds(part: OoxmlPart): ReadonlySet<string> {
  const cached = controlIdsByPart.get(part);
  if (cached) return cached;
  const empty = emptyTocPlaceholderParagraphIds(part);
  const ids = new Set(
    empty.size === 0
      ? []
      : detectBodyTocs(part)
          .filter((toc) => empty.has(toc.beginParagraphId))
          .map((toc) => tocControlId(toc, part))
  );
  controlIdsByPart.set(part, ids);
  return ids;
}

/** The empty TOC whose gallery content control holds the paragraph, as its heading. */
export function emptyTocOwningParagraph(
  part: OoxmlPart,
  paragraphId: string
): DetectedToc | undefined {
  const empty = emptyTocPlaceholderParagraphIds(part);
  if (empty.size === 0) return undefined;
  const toc = tocOwningParagraph(part, paragraphId);
  return toc && empty.has(toc.beginParagraphId) ? toc : undefined;
}

const TOC_CHROME = '.docx-content-control-chrome[data-docx-toc]';

/**
 * The TOC control id of the label tab the pointer is on, or on its way to, or null.
 *
 * The Refresh button takes the pointer, so its event names its chrome. The rest of the tab
 * lets the pointer through to the text below it. So while a tab shows by hover, the box that
 * holds the tab and the region's first boundary box keeps the hover: a pointer that leaves
 * the region on a slant toward the button crosses the page above the region, not the tab.
 */
export function tocTabUnderPointer(
  pagesLayer: HTMLElement,
  event: MouseEvent,
  hoveredControlId: string | null
): string | null {
  const target = event.target as Element | null;
  const chrome = target?.closest?.<HTMLElement>(TOC_CHROME);
  if (chrome) return chrome.getAttribute('data-docx-content-control');
  if (hoveredControlId === null) return null;
  for (const shown of pagesLayer.querySelectorAll<HTMLElement>(
    `${TOC_CHROME}[data-toc-empty][data-hover]`
  )) {
    if (shown.getAttribute('data-docx-content-control') !== hoveredControlId) continue;
    // The tab beside the page, when it shows there (`surface-toc-gutter-tab`), else the
    // painted one above the region.
    const beside = [
      ...(pagesLayer.parentElement?.querySelectorAll<HTMLElement>('.docx-toc-gutter-tab') ?? []),
    ].find((copy) => copy.dataset.docxContentControl === hoveredControlId);
    const tab = (beside ?? shown.querySelector('.docx-toc-tab'))?.getBoundingClientRect();
    const region = shown.querySelector('.docx-content-control-boundary')?.getBoundingClientRect();
    if (!tab || tab.width === 0 || !region) continue;
    if (
      event.clientX >= Math.min(tab.left, region.left) &&
      event.clientX <= Math.max(tab.right, region.right) &&
      event.clientY >= tab.top &&
      event.clientY <= Math.max(tab.bottom, region.top)
    )
      return hoveredControlId;
  }
  return null;
}
