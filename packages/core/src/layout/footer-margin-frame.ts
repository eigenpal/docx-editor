// A footer whose only paragraph is a centered text frame that sits at the top margin.
//
// `w:framePr` (CT_FramePr, ECMA-376 Part 1 §17.3.1.11) in a footer (`w:ftr`, CT_HdrFtr, §17.10.3)
// with `w:wrap="notBeside"` (ST_Wrap, §17.18.104), `w:hAnchor="text"` (ST_HAnchor, §17.18.35),
// `w:xAlign="center"`, and no vertical position. In compatibility mode 15 the frame starts at the
// top page margin, not in the footer band, and the body of each page that shows the footer starts
// below it. The frame does this with and without text: an empty frame is as high as its
// paragraph mark. The footer itself keeps no height.
//
// The specification makes the page the default of an omitted `w:vAnchor` (ST_VAnchor,
// §17.18.100). Measured output instead treats an omitted anchor here as `margin`. On a page with
// 72pt margins, a 12pt mark starts the body at 85.8pt, and a 16pt mark at 90.4pt. A header that
// ends lower still sets the body start.
//
// Only the measured attributes take this lane. A size, a distance, an offset, `w:yAlign`, or
// another anchor, wrap, or alignment keeps its earlier layout, and so do earlier modes.

import { paragraphFrameAttributes } from './paragraph-frame.ts';
import type { HeaderFooterStoryLayout } from './hf-layout.ts';
import type { ParagraphFragmentRecord } from './semantic-records.ts';

type FrameProperties = Parameters<typeof paragraphFrameAttributes>[0];

/** Whether the merged frame attributes are exactly those of a top margin footer frame. */
export function framesFooterAtTopMargin(properties: FrameProperties): boolean {
  const attributes = paragraphFrameAttributes(properties);
  if (!attributes) return false;
  const { wrap, hAnchor, xAlign, vAnchor, ...others } = attributes;
  return (
    wrap === 'notBeside' &&
    hAnchor === 'text' &&
    xAlign === 'center' &&
    (vAnchor === undefined || vAnchor === 'margin') &&
    Object.keys(others).length === 0
  );
}

/** Whether the frame's line has no spacing (`w:spacing`) or indent (`w:ind`) of its own. */
export function isBareFrameLine({ spacing, indent }: ParagraphFragmentRecord): boolean {
  return (
    spacing.before === 0 &&
    spacing.after === 0 &&
    indent.left === 0 &&
    indent.right === 0 &&
    indent.firstLine === 0 &&
    indent.hanging === 0
  );
}

/**
 * The room below the top page margin that `footer` takes from the body, or 0. Only a frame that
 * the story frame lane placed (`outOfFlow`) takes room; one that kept ordinary flow does not.
 */
export function footerTopMarginRoom(footer: HeaderFooterStoryLayout | undefined): number {
  const fragment = footer?.fragments?.length === 1 ? footer.fragments[0]! : undefined;
  return fragment?.kind === 'paragraph' &&
    fragment.outOfFlow &&
    framesFooterAtTopMargin(fragment.props)
    ? fragment.box.height
    : 0;
}

/** The part of a layout reuse key that names the body room a header or footer story takes. */
export function storyRoomToken(story: HeaderFooterStoryLayout): string {
  const room = footerTopMarginRoom(story);
  return room > 0 ? `${story.flowHeight}^${room}` : String(story.flowHeight);
}
