// A picture in a text frame at the top of a header, placed on the sheet.
//
// `w:framePr` (CT_FramePr, ECMA-376 Part 1 §17.3.1.11) with `w:hAnchor="page"` (ST_HAnchor,
// §17.18.35) and `w:vAnchor="page"` (ST_VAnchor, §17.18.100) takes its paragraph out of the
// header (`w:hdr`, CT_HdrFtr, §17.10.4). A picture in it, even one on the line (`wp:inline`,
// CT_Inline, §20.4.2.8, in `w:drawing`, CT_Drawing, §17.3.3.9), then takes no room in the
// header. Header lines and body lines wrap around the authored frame box, not around the
// picture: `w:hRule="exact"` (ST_HeightRule, §17.18.37) fixes the height of that box.
// `w:wrap` (ST_Wrap, §17.18.104) of `auto` or `around` leaves text beside the frame, and
// `none` leaves the text in place under it.
//
// This lane is narrow on purpose. It takes one such frame, in front of ordinary paragraphs, in
// a header whose text wraps around anchored objects. Every other form keeps the flow it had.

import type { ExclusionZone } from './drawing-exclusion.ts';
import {
  WML_NAMESPACE_URI as W,
  type OoxmlElement,
  type OoxmlNode,
} from '../store/package/ooxml-tree.ts';
import { paragraphFrameZone } from './paragraph-frame-exclusion.ts';
import { MODERN_FRAME_PASSAGE_PT, passageBesideFrame } from './paragraph-frame-flow.ts';
import {
  paragraphFrameOrigin,
  readParagraphFrame,
  translateParagraphFragment,
  type ParagraphFrame,
} from './paragraph-frame.ts';
import type {
  BlockFragmentRecord,
  HeaderFooterStoryRecord,
  LayoutBox,
  ParagraphFragmentRecord,
} from './semantic-records.ts';
import {
  storyFrameOrigins,
  storyTopOnSheet,
  type StoryFrameGeometry,
} from './story-frame-sheet.ts';

type Flow = { readonly blocks: BlockFragmentRecord[]; readonly bottom: number };

/** Lays out the frame paragraph alone, with its inline picture, at the frame width. */
export type PictureFrameLayout = (paragraph: OoxmlElement, width: number) => Flow;

/** Points by which a box may touch an edge it must not cross. */
const EDGE_SLACK = 0.01;
/** A frame paragraph with more parts than this keeps the ordinary flow. */
const MAX_PARTS = 64;
/** Parts of a paragraph or a run that hold no content of their own. */
const MARKERS = new Set(['bookmarkStart', 'bookmarkEnd', 'proofErr']);
/** Paragraph properties that break the page, end a section, or record a revision. */
const REFUSED_PROPERTIES = new Set(['pageBreakBefore', 'sectPr', 'pPrChange']);
const REVISIONS = new Set(['ins', 'del', 'moveFrom', 'moveTo', 'rPrChange']);

/** A frame with a fixed box at a numeric place on the sheet. */
function sheetPictureFrame(
  frame: ParagraphFrame | null | undefined
): frame is ParagraphFrame & { readonly height: number } {
  return (
    !!frame &&
    frame.horizontalAnchor === 'page' &&
    frame.verticalAnchor === 'page' &&
    frame.xAlign === undefined &&
    frame.yAlign === undefined &&
    frame.x >= 0 &&
    frame.y > 0 &&
    !frame.autoWidth &&
    frame.heightRule === 'exact' &&
    frame.height !== undefined &&
    (frame.wrap === 'auto' || frame.wrap === 'around' || frame.wrap === 'none')
  );
}

const childNodes = (node: OoxmlElement): readonly OoxmlNode[] => node.children;

/** Whether run properties, of a run or of the paragraph mark, record a revision. */
const holdsRevision = (properties: OoxmlElement): boolean =>
  childNodes(properties).some((mark) => mark.kind !== 'textValue' && REVISIONS.has(mark.localName));

/** Whether the paragraph holds one run-level drawing and nothing else that shows or reviews. */
function holdsOnePicture(paragraph: OoxmlElement): boolean {
  let parts = 0;
  let drawings = 0;
  for (const child of childNodes(paragraph)) {
    if (child.kind === 'textValue' || child.namespaceUri !== W || ++parts > MAX_PARTS) return false;
    if (MARKERS.has(child.localName)) continue;
    if (child.kind === 'paragraphProperties') {
      for (const property of childNodes(child)) {
        if (property.kind === 'textValue') continue;
        if (REFUSED_PROPERTIES.has(property.localName)) return false;
        if (property.localName === 'rPr' && holdsRevision(property)) return false;
      }
      continue;
    }
    if (child.localName !== 'r') return false;
    for (const part of childNodes(child)) {
      if (part.kind === 'textValue' || part.namespaceUri !== W || ++parts > MAX_PARTS) return false;
      if (part.localName === 'rPr') {
        if (holdsRevision(part)) return false;
        continue;
      }
      if (part.kind !== 'drawing' || !isInlinePicture(part)) return false;
      drawings += 1;
    }
  }
  return drawings === 1;
}

function isInlinePicture(drawing: OoxmlElement): boolean {
  const nested = (node: OoxmlElement, name: string): OoxmlElement | undefined =>
    childNodes(node).find(
      (child): child is OoxmlElement => child.kind !== 'textValue' && child.localName === name
    );
  let node: OoxmlElement | undefined = drawing;
  for (const name of ['inline', 'graphic', 'graphicData', 'pic']) node = node && nested(node, name);
  return node !== undefined;
}

/** The paragraph's one line with its one picture, when the picture lies in a `size` box. */
function pictureInBox(
  flow: Flow,
  size: { readonly width: number; readonly height: number }
): ParagraphFragmentRecord | undefined {
  const [fragment] = flow.blocks;
  if (flow.blocks.length !== 1 || fragment?.kind !== 'paragraph') return undefined;
  if (
    fragment.lines.length !== 1 ||
    fragment.marker ||
    fragment.borders?.length ||
    fragment.bottomBorder ||
    fragment.shading
  )
    return undefined;
  const { drawings, spans } = fragment.lines[0]!;
  const picture = drawings?.length === 1 ? drawings[0]! : undefined;
  if (!picture || spans.some((span) => span.text.trim())) return undefined;
  // The corners are the turned box, before any clip.
  const corners = [
    { x: picture.x, y: picture.y },
    { x: picture.x + picture.width, y: picture.y + picture.height },
    ...picture.geometry.transformedCorners,
  ];
  return corners.every(
    ({ x, y }) =>
      x >= -EDGE_SLACK &&
      y >= -EDGE_SLACK &&
      x <= size.width + EDGE_SLACK &&
      y <= size.height + EDGE_SLACK
  )
    ? fragment
    : undefined;
}

/** The band text keeps clear of, or undefined for a frame that wraps no text. */
function frameZone(
  frame: ParagraphFrame,
  box: LayoutBox,
  paragraphId: string,
  anchorId: string,
  width: number
): ExclusionZone | undefined {
  const passage = passageBesideFrame(frame, MODERN_FRAME_PASSAGE_PT);
  if (!passage) return undefined;
  return paragraphFrameZone({
    box,
    passage,
    wrap: frame.wrap,
    hSpace: frame.hSpace,
    vSpace: frame.vSpace,
    groupId: paragraphId,
    anchorId,
    sourceOrder: 0,
    pageFramed: true,
    columnIndex: 0,
    left: 0,
    width,
  });
}

/**
 * Lay out a header around its picture frame. Null when the header falls outside this lane, so
 * the caller keeps the flow it had.
 *
 * `admitted` skips the checks that can change with the page. A layout without a page context
 * makes that decision once, so the header has one form on every page.
 */
export function placeHeaderPictureFrame(
  blocks: readonly OoxmlElement[],
  layout: {
    readonly story: (source: readonly OoxmlElement[], zones?: readonly ExclusionZone[]) => Flow;
    readonly pictureFrame?: PictureFrameLayout;
  },
  geometry: StoryFrameGeometry,
  frameOf: (paragraph: OoxmlElement) => ParagraphFrame | null | undefined,
  admitted: boolean
): Flow | null {
  const [paragraph, ...ordinary] = blocks;
  const { pageWidth, pageHeight, marginLeft } = geometry;
  if (
    !layout.pictureFrame ||
    !geometry.anchorsWrapText ||
    geometry.footer ||
    pageWidth === undefined ||
    pageHeight === undefined ||
    marginLeft === undefined ||
    paragraph?.kind !== 'paragraph' ||
    ordinary.length === 0 ||
    !holdsOnePicture(paragraph) ||
    ordinary.some((block) => block.kind !== 'paragraph' || frameOf(block) !== undefined)
  )
    return null;
  const frame = frameOf(paragraph);
  if (!sheetPictureFrame(frame)) return null;
  const { width, height } = frame;
  if (frame.x + width > pageWidth + EDGE_SLACK || frame.y + height > pageHeight + EDGE_SLACK)
    return null;
  const origins = storyFrameOrigins(frame, geometry, storyTopOnSheet(geometry, 0), 0);
  if (!origins) return null;
  const picture = pictureInBox(layout.pictureFrame(paragraph, width), { width, height });
  if (!picture) return null;
  const box = { ...paragraphFrameOrigin(frame, origins, { width, height }), width, height };
  const contentWidth = Math.max(1, geometry.contentWidth);
  // The frame paragraph owns the zone, so it reaches the first line of the text after it.
  const zone = frameZone(frame, box, paragraph.id, paragraph.id, contentWidth);
  // A frame across the whole column leaves no text beside it.
  if (!admitted && zone?.input.mode === 'topAndBottom') return null;
  const flow = layout.story(ordinary, zone ? [zone] : []);
  // Another object that wraps the header's text would also meet the frame.
  if (!admitted && geometry.wrapZones?.().some((other) => other.sourceKind !== 'frame'))
    return null;
  return {
    blocks: [
      {
        ...translateParagraphFragment(picture, box.x, box.y),
        outOfFlow: true,
        clipToBox: true,
        box,
      },
      ...flow.blocks,
    ],
    bottom: flow.bottom,
  };
}

/** The frame of a fragment this lane placed: no other lane places a picture in a story frame. */
function placedPictureFrame(fragment: BlockFragmentRecord | undefined): ParagraphFrame | undefined {
  if (
    fragment?.kind !== 'paragraph' ||
    !fragment.outOfFlow ||
    !fragment.clipToBox ||
    fragment.positionedFrame ||
    !fragment.lines[0]?.drawings?.length
  )
    return undefined;
  const frame = readParagraphFrame(fragment.props);
  return sheetPictureFrame(frame) ? frame : undefined;
}

/** Whether a header holds a picture frame that body text may wrap around. */
export function storyHasWrappingPictureFrame(story: {
  readonly fragments: readonly BlockFragmentRecord[];
}): boolean {
  const frame = placedPictureFrame(story.fragments[0]);
  return frame !== undefined && frame.wrap !== 'none';
}

/**
 * The body zone of one placed header's picture frame, in the coordinates of `contentBox`. A
 * zone wholly above or below the content box is left out.
 */
export function furniturePictureFrameZones(
  story: HeaderFooterStoryRecord,
  contentBox: LayoutBox
): readonly ExclusionZone[] {
  const fragment = story.fragments[0];
  const frame = placedPictureFrame(fragment);
  if (!frame || fragment?.kind !== 'paragraph') return [];
  return furnitureFrameZones(frame, fragment.box, fragment.paragraphId, story, contentBox);
}

/** The body zone of a frame that a header holds at `placed`, in story coordinates. */
export function furnitureFrameZones(
  frame: ParagraphFrame,
  placed: LayoutBox,
  nodeId: string,
  story: HeaderFooterStoryRecord,
  contentBox: LayoutBox
): readonly ExclusionZone[] {
  const box = {
    ...placed,
    x: story.box.x + placed.x - contentBox.x,
    y: story.box.y + placed.y - contentBox.y,
  };
  // No body paragraph anchors it: the zone reaches every body line on the page.
  const zone = frameZone(frame, box, nodeId, '', contentBox.width);
  if (
    !zone ||
    zone.verticalBand.y >= contentBox.height ||
    zone.verticalBand.y + zone.verticalBand.height <= 0
  )
    return [];
  return [
    Object.freeze({
      ...zone,
      sourceKind: 'furniture' as const,
      sourceOrder: -1,
      furnitureSource: Object.freeze({
        partName: story.partName,
        kind: 'frame' as const,
        nodeId,
      }),
    }),
  ];
}
