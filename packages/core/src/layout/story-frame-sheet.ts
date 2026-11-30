// Sheet geometry for text frames in a header or footer story.
//
// A `w:framePr` (CT_FramePr, ECMA-376 Part 1 §17.3.1.11) positions its frame against the base
// that `w:hAnchor` (ST_HAnchor, §17.18.35) and `w:vAnchor` (ST_VAnchor, §17.18.100) name: the
// page, the margin, or the text. A header or footer story lays out in its own coordinates, with
// its top at y 0, so a frame anchored to the page or the margin needs the story's place on the
// sheet. A frame that allows no text beside it (`w:wrap="notBeside"`, ST_Wrap, §17.18.104) moves
// the story lines its band crosses below it.

import type { ExclusionZone } from './drawing-exclusion.ts';
import type { ParagraphFrame, ParagraphFrameOrigins } from './paragraph-frame.ts';
import type { LayoutBox } from './semantic-records.ts';

/** The sheet geometry a header or footer story places its frames against. */
export interface StoryFrameGeometry {
  readonly contentWidth: number;
  readonly pageWidth?: number;
  readonly marginLeft?: number;
  readonly marginTop?: number;
  readonly marginBottom?: number;
  readonly pageHeight?: number;
  readonly storyDistance?: number;
  readonly footer?: boolean;
  /**
   * The story's floating objects that wrap text, read after the story without its frames is
   * laid out. A self-sized frame that meets one keeps the ordinary flow.
   */
  readonly wrapZones?: () => readonly ExclusionZone[];
}

/**
 * The story's top, measured from the sheet's top edge: `storyDistance` below it for a header,
 * and for a footer the story's height above the point `storyDistance` over the sheet's bottom
 * edge. The frames take no story room, so the height of the story without them sets it.
 */
export function storyTopOnSheet(
  geometry: StoryFrameGeometry,
  storyHeight: number
): number | undefined {
  const { pageHeight, storyDistance, footer } = geometry;
  if (storyDistance === undefined || !Number.isFinite(storyDistance)) return undefined;
  if (!footer) return storyDistance;
  return pageHeight !== undefined && Number.isFinite(pageHeight)
    ? pageHeight - storyDistance - storyHeight
    : undefined;
}

/**
 * The origins a story frame resolves against, in story coordinates. A text-anchored frame
 * reads only its anchor's top, so its page and margin keep no vertical extent; one anchored to
 * the page or the margin needs `storyTop`, or it has no origin (undefined).
 */
export function storyFrameOrigins(
  frame: ParagraphFrame,
  geometry: StoryFrameGeometry,
  storyTop: number | undefined,
  anchorTop: number
): ParagraphFrameOrigins | undefined {
  const width = Math.max(1, geometry.contentWidth);
  const column = { x: 0, y: 0, width, height: Number.MAX_SAFE_INTEGER };
  const pageWidth = geometry.pageWidth ?? width;
  const page = { x: -(geometry.marginLeft ?? 0), width: pageWidth };
  const text = { ...column, y: anchorTop };
  if (frame.verticalAnchor === 'text')
    return {
      pageNumber: 1,
      page: { ...page, y: Number.NEGATIVE_INFINITY, height: 0 },
      margin: column,
      text,
    };
  const { pageHeight } = geometry;
  if (storyTop === undefined || pageHeight === undefined || !Number.isFinite(pageHeight))
    return undefined;
  const marginTop = geometry.marginTop ?? 0;
  // The margin's vertical extent lies between the top and bottom page margins (`w:pgMar`).
  const marginHeight = Math.max(0, pageHeight - marginTop - (geometry.marginBottom ?? 0));
  return {
    pageNumber: 1,
    page: { ...page, y: -storyTop, height: pageHeight },
    margin: { x: 0, y: marginTop - storyTop, width, height: marginHeight },
    text,
  };
}

/** The box a wrapping floating object keeps clear of text, its wrap distances included. */
export function exclusionZoneBox(zone: ExclusionZone): LayoutBox {
  const { contentBounds, wrapDistances } = zone.input;
  return {
    x: contentBounds.x - wrapDistances.left,
    y: zone.verticalBand.y,
    width: contentBounds.width + wrapDistances.left + wrapDistances.right,
    height: zone.verticalBand.height,
  };
}

/**
 * The exclusion of a frame that keeps text off both its sides. Its band holds its place on the
 * sheet, so it moves every story line it crosses below it, the lines before its anchor too.
 */
export function notBesideFrameZone(
  box: LayoutBox,
  frame: ParagraphFrame,
  groupId: string,
  anchorId: string,
  sourceOrder: number,
  contentWidth: number
): ExclusionZone {
  const { hSpace, vSpace } = frame;
  return {
    sourceKind: 'frame',
    sourceOrder,
    drawingNodeId: `frame:${groupId}`,
    anchorParagraphId: anchorId,
    anchorModelStart: 0,
    pageFramedBand: true,
    paintLayer: 'inFront',
    relativeHeight: 0,
    allowOverlap: true,
    columnIndex: 0,
    y: box.y,
    verticalBand: {
      x: box.x - hSpace,
      y: box.y - vSpace,
      width: box.width + 2 * hSpace,
      height: box.height + 2 * vSpace,
    },
    input: {
      mode: 'topAndBottom',
      contentBounds: box,
      polygon: null,
      clipPolygon: null,
      wrapDistances: { left: hSpace, right: hSpace, top: vSpace, bottom: vSpace },
      effectInsets: { left: 0, right: 0, top: 0, bottom: 0 },
      textSide: 'bothSides',
      contentLeft: 0,
      contentRight: Math.max(1, contentWidth),
    },
  };
}
