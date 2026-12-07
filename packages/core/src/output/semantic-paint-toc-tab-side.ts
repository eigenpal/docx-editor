// Where the label tab of a table of contents goes when the region starts below other content
// on its page, or below a header that reaches into the space above it: beside the page, level
// with the region's first line. Above the region, the tab covered that content.

import type { PageRecord, ParagraphFragmentRecord } from '@docx-editor.dev/core/layout';
import { paragraphIsRtl } from '../layout/rtl-paragraph.ts';

/** Rounding slack, in layout points, when an edge of one box meets an edge of another. */
const EPSILON = 0.01;

/** The tab beside the page: which side, and the middle of the first line in content points. */
export interface TocTabOutside {
  readonly side: 'left' | 'right';
  readonly lineMiddle: number;
}

/**
 * Where the tab of the region `region` (content-box points) goes beside the page, or null
 * when nothing on the page comes before the region and the header (ECMA-376 Part 1, 17.10.4)
 * ends above the tab's place: then only the top margin is above it, and the tab stays above
 * the region. `tabHeight` is the tab's height in layout points.
 *
 * The side is the side the text starts from: the left, or the right when the region's first
 * paragraph is right-to-left (`w:bidi`, ECMA-376 Part 1, 17.3.1.6).
 */
export function tocTabOutside(
  page: PageRecord,
  region: { readonly x: number; readonly y: number; readonly width: number },
  tabHeight = 0
): TocTabOutside | null {
  // Content in the region's own column only, and only what takes room in the flow: a frame
  // out of the flow, or an empty fragment, is not text the tab can cover.
  const inColumn = (fragment: PageRecord['fragments'][number]) =>
    fragment.box.height > EPSILON &&
    !(fragment.kind === 'paragraph' && fragment.outOfFlow) &&
    fragment.box.x < region.x + region.width - EPSILON &&
    fragment.box.x + fragment.box.width > region.x + EPSILON;
  const contentBefore = page.fragments.some(
    (fragment) => inColumn(fragment) && fragment.box.y + fragment.box.height <= region.y + EPSILON
  );
  if (!contentBefore && !headerAbove(page, region.y, tabHeight)) return null;
  const first = page.fragments.find(
    (fragment): fragment is ParagraphFragmentRecord =>
      fragment.kind === 'paragraph' &&
      inColumn(fragment) &&
      fragment.box.y + fragment.box.height > region.y + EPSILON
  );
  const line = first?.lines.find((candidate) => candidate.box.y + candidate.box.height > region.y);
  const lineMiddle = line ? line.box.y + line.box.height / 2 : region.y;
  return { side: first && paragraphIsRtl(first.props) ? 'right' : 'left', lineMiddle };
}

/**
 * Whether the header's content reaches into the band of `tabHeight` points above the region
 * top `regionY` (content-box points). Header boxes are in page points; their fragments are
 * relative to the header box.
 */
function headerAbove(page: PageRecord, regionY: number, tabHeight: number): boolean {
  const header = page.header;
  if (!header || tabHeight <= 0) return false;
  let bottom = -Infinity;
  for (const fragment of header.fragments) {
    if (fragment.box.height <= EPSILON) continue;
    bottom = Math.max(bottom, header.box.y + fragment.box.y + fragment.box.height);
  }
  return bottom > page.contentBox.y + regionY - tabHeight + EPSILON;
}
