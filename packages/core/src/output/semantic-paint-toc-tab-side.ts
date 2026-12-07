// Where the label tab of a table of contents goes when the region starts below other content
// on its page: beside the page, level with the region's first line. Above the region, the tab
// covered the last line of that content.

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
 * when nothing on the page comes before the region: then only the top margin is above it,
 * and the tab stays above the region.
 *
 * The side is the side the text starts from: the left, or the right when the region's first
 * paragraph is right-to-left (`w:bidi`, ECMA-376 Part 1, 17.3.1.6).
 */
export function tocTabOutside(
  page: PageRecord,
  region: { readonly x: number; readonly y: number; readonly width: number }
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
  if (!contentBefore) return null;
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
