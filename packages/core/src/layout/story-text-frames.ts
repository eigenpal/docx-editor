// Text frames in a header or footer story that are positioned against their anchor paragraph.
//
// A `w:framePr` paragraph with `w:vAnchor="text"` takes no room in the story: it sits at its
// authored offset from the top of the next ordinary paragraph or table, and horizontally against the
// page, the margins or the column, with `w:xAlign` superseding `w:x`. The story's own text keeps
// its flow, so the frame never changes the height the header or footer reserves. A frame that
// does not wrap text (`w:wrap="none"`) may also size itself to its one line, align with
// `w:xAlign`, and hold fields, which is how page numbers sit beside a footer's text. A frame
// that wraps text around itself may do the same when it holds one line of inline content and
// stays clear of the story's own content. The form of that line does not matter: `7`, `vii`,
// `- 7 -` (`w:pgNumType/@w:fmt`, §17.6.12) and `Page 7 of 9` are sized and aligned alike.
//
// ECMA-376 Part 1 §17.3.1.11 (`framePr`): "Text frames are paragraphs of text in a document
// which are positioned in a separate region or frame in the document". For `y`: "This absolute
// position is specified relative to the vertical anchor specified by the vAnchor attribute for
// this text frame." So the frame keeps its own position and line height, and it does not add
// a line to the story. Header and footer parts (§17.10.3 `ftr`, §17.10.4 `hdr`) hold ordinary
// block-level paragraphs, so the same `framePr` rules apply there.

import {
  WML_NAMESPACE_URI as W,
  type OoxmlElement,
  type OoxmlNode,
} from '../store/package/ooxml-tree.ts';
import {
  paragraphFrameOrigin,
  readParagraphFrame,
  translateParagraphFragment,
  type ParagraphFrame,
} from './paragraph-frame.ts';
import { meetsOrdinaryContent } from './header-positioned-frames.ts';
import { shrinkSingleLineFrame } from './paragraph-frame-flow.ts';
import { characterStyleFields } from './field-character-style.ts';
import {
  countFrameFields,
  pageFieldGrowth,
  type FrameFieldCount,
} from './frame-page-field-growth.ts';
import type { BlockFragmentRecord, ParagraphFragmentRecord } from './semantic-records.ts';

const MAX_NODES = 4096;
const MAX_GROUPS = 16;
/** An admitted self-sized line lays out in this many story widths before it may wrap. */
const ADMITTED_LINE_WIDTHS = 8;
/** Elements a frame paragraph in this lane may not hold. */
const REFUSED = new Set([
  'drawing',
  'pict',
  'object',
  'sectPr',
  'tbl',
  'footnoteReference',
  'endnoteReference',
  'pageBreakBefore',
  'framePr',
]);
/** Fields a wrapping frame of fixed width may not hold; a frame that sizes itself may hold any. */
const FIELDS = new Set(['fldChar', 'fldSimple', 'instrText']);

type Flow = { readonly blocks: BlockFragmentRecord[]; readonly bottom: number };
const key = (block: BlockFragmentRecord) =>
  block.kind === 'paragraph' ? block.paragraphId : block.tableId;

interface FrameGroup {
  readonly frame: ParagraphFrame;
  readonly paragraphs: readonly OoxmlElement[];
  readonly anchorId: string;
  /** For a self-sized frame that wraps text: the fields its line holds. */
  readonly fields?: FrameFieldCount;
}

function directFrame(paragraph: OoxmlElement): ParagraphFrame | null | undefined {
  const nodes: readonly OoxmlNode[] = paragraph.children;
  const properties = nodes.find((child) => child.kind === 'paragraphProperties');
  const children: readonly OoxmlNode[] =
    properties?.kind === 'paragraphProperties' ? properties.children : [];
  const framed = children.filter(
    (child): child is OoxmlElement =>
      child.kind !== 'textValue' && child.namespaceUri === W && child.localName === 'framePr'
  );
  if (!framed.length) return undefined;
  if (framed.length > 1) return null;
  const attributes: Record<string, string> = {};
  for (const attribute of framed[0]!.attributes) {
    if (attribute.namespaceUri !== W || Object.hasOwn(attributes, attribute.localName)) return null;
    attributes[attribute.localName] = attribute.value;
  }
  return readParagraphFrame([{ localName: 'framePr', attributes }]);
}

/** Direct paragraph properties a self-sized frame beside the text may carry. */
const SELF_SIZED_PROPERTIES = new Set(['pStyle', 'framePr', 'jc', 'tabs', 'rPr']);

/** Whether the paragraph's direct properties leave its frame's geometry to the frame itself. */
function plainFrameProperties(paragraph: OoxmlElement): boolean {
  const properties = paragraph.children.find((child) => child.kind === 'paragraphProperties');
  if (properties?.kind !== 'paragraphProperties') return true;
  return properties.children.every(
    (child) =>
      child.namespaceUri === W &&
      (SELF_SIZED_PROPERTIES.has(child.localName) ||
        // A right indent only trims the self-sized frame's far edge.
        (child.localName === 'ind' &&
          child.attributes.every((item) => item.localName === 'right' || item.localName === 'end')))
  );
}

/**
 * Whether the story holds floating content, a DrawingML anchor or legacy VML, or more markup
 * than the bound. A frame beside the text is placed only where nothing else floats.
 */
function holdsFloatingContent(blocks: readonly OoxmlElement[]): boolean {
  const pending: OoxmlNode[] = [...blocks];
  let count = 0;
  while (pending.length) {
    const node = pending.pop()!;
    if (node.kind === 'textValue') continue;
    if (++count > MAX_NODES * 4) return true;
    if (node.localName === 'anchor' || node.localName === 'pict' || node.localName === 'object')
      return true;
    for (const child of node.children) pending.push(child);
    if (count + pending.length > MAX_NODES * 4) return true;
  }
  return false;
}

/**
 * The box a self-sized frame may need on any page, with its distance from the text: it grows
 * away from its alignment edge by the room its page fields may take on a later page.
 */
function selfSizedReach(
  box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
  fragment: ParagraphFragmentRecord,
  frame: ParagraphFrame,
  fields: FrameFieldCount
): { readonly x: number; readonly y: number; readonly width: number; readonly height: number } {
  const extra = pageFieldGrowth(fragment.lines[0], fields);
  const shift = frame.xAlign === 'right' ? extra : frame.xAlign === 'center' ? extra / 2 : 0;
  return {
    x: box.x - shift - frame.hSpace,
    y: box.y,
    width: box.width + extra + 2 * frame.hSpace,
    height: box.height,
  };
}

/** Bounded text content and revisions, fields when allowed, with at least one visible character. */
function plainContent(paragraph: OoxmlElement, fields: boolean): boolean {
  const pending: OoxmlNode[] = [...paragraph.children];
  let count = 0;
  let visible = false;
  while (pending.length) {
    const node = pending.pop()!;
    if (node.kind === 'textValue') {
      visible ||= node.value.trim().length > 0;
      continue;
    }
    if (++count > MAX_NODES || node.namespaceUri !== W) return false;
    if (node.kind !== 'paragraphProperties' && REFUSED.has(node.localName)) return false;
    if (!fields && FIELDS.has(node.localName)) return false;
    // A simple field shows its result even before the file caches one.
    visible ||= node.localName === 'fldSimple';
    if (
      node.localName === 'br' &&
      node.attributes.some((item) => item.localName === 'type' && item.value !== 'textWrapping')
    )
      return false;
    if (node.kind !== 'paragraphProperties') pending.push(...node.children);
  }
  return visible;
}

/** Groups of adjacent frame paragraphs with equal properties, each with its anchor paragraph. */
function textFrameGroups(blocks: readonly OoxmlElement[]): readonly FrameGroup[] | null {
  let floating: boolean | undefined;
  type Open = { frame: ParagraphFrame; paragraphs: OoxmlElement[]; fields?: FrameFieldCount };
  const groups: Open[] = [];
  const anchored: FrameGroup[] = [];
  let open: Open | undefined;
  for (const block of blocks) {
    const frame = block.kind === 'paragraph' ? directFrame(block) : undefined;
    if (frame === undefined) {
      // The next ordinary block, a paragraph or a table, anchors every group waiting for one.
      for (const group of groups.splice(0)) anchored.push({ ...group, anchorId: block.id });
      open = undefined;
      continue;
    }
    if (!frame || frame.verticalAnchor !== 'text' || frame.dropCap !== undefined) return null;
    // A wrapping frame needs fixed geometry and plain text, unless it sizes itself to its one
    // line; one that wraps nothing may size itself, align, and hold fields. The lane places
    // every page alike, so it never takes inside or outside alignment, which follows odd and
    // even pages.
    const free = frame.wrap === 'none';
    // `w:framePr` without `w:w` (CT_FramePr, ECMA-376 Part 1 §17.3.1.11): the frame is as wide
    // as its content, whatever that inline content is. A page number in any `w:fmt`
    // (ST_NumberFormat, §17.18.59), several fields, or text alone all measure the same way.
    // A STYLEREF result (§17.16.5.59) follows the headings of each page, and nothing bounds its
    // length, so no room decided once can hold it: that frame keeps the ordinary flow.
    const selfSized =
      frame.autoWidth &&
      (frame.wrap === 'around' || frame.wrap === 'auto') &&
      plainFrameProperties(block) &&
      characterStyleFields(block).length === 0 &&
      !(floating ??= holdsFloatingContent(blocks));
    const sized = free || selfSized;
    if (
      (!sized && (frame.autoWidth || frame.xAlign !== undefined)) ||
      frame.xAlign === 'inside' ||
      frame.xAlign === 'outside' ||
      !plainContent(block, sized)
    )
      return null;
    if (open && open.frame.token === frame.token) open.paragraphs.push(block);
    else {
      open = {
        frame,
        paragraphs: [block],
        ...(selfSized ? { fields: countFrameFields(block) } : {}),
      };
      groups.push(open);
      if (groups.length + anchored.length > MAX_GROUPS) return null;
    }
  }
  return groups.length ? null : anchored;
}

/**
 * The frame's paragraphs laid out at the frame width. A frame without `w:w` holds one line of one
 * paragraph and shrinks to it, the way a page number does; any other auto-width frame is refused.
 */
function sizedFrame(
  group: FrameGroup,
  layoutFrame: (paragraphs: readonly OoxmlElement[], width: number) => Flow,
  storyWidth: number,
  admitted: boolean
): {
  readonly frame: ParagraphFrame;
  readonly fragments: readonly ParagraphFragmentRecord[];
  readonly contentHeight: number;
} | null {
  const auto = group.frame.autoWidth;
  if (auto && group.paragraphs.length !== 1) return null;
  const laidOut = (width: number) => {
    const flow = layoutFrame(group.paragraphs, width);
    if (flow.blocks.length !== group.paragraphs.length) return null;
    const fragments = flow.blocks.filter(
      (block): block is ParagraphFragmentRecord => block.kind === 'paragraph'
    );
    return fragments.length === flow.blocks.length ? { fragments, bottom: flow.bottom } : null;
  };
  const flow = laidOut(auto ? storyWidth : group.frame.width);
  if (!flow) return null;
  if (!auto) return { frame: group.frame, fragments: flow.fragments, contentHeight: flow.bottom };
  const fit = (candidate: typeof flow) =>
    shrinkSingleLineFrame(candidate.fragments[0]!) ?? emptyFrame(candidate.fragments[0]!);
  let sized = flow;
  let fitted = fit(flow);
  if (!fitted && admitted) {
    // The story already placed this frame beside its text for every page. A page whose value
    // makes the line longer than the story width must not send the frame back to the flow, or
    // the story would change its height on that page only. The line stays one line, up to
    // the bound on its width; past that bound the page falls back, as it did before.
    const wide = laidOut(storyWidth * ADMITTED_LINE_WIDTHS);
    if (wide) {
      sized = wide;
      fitted = fit(wide);
    }
  }
  if (!fitted) return null;
  return {
    frame: { ...group.frame, width: fitted.width },
    fragments: [fitted.fragment],
    contentHeight: sized.bottom,
  };
}

/**
 * A one-line frame with nothing to paint, such as a simple field before its page is known, has
 * no width. It keeps its place in the lane, so the page that fills it does not change the lane.
 */
function emptyFrame(
  fragment: ParagraphFragmentRecord
): { readonly width: number; readonly fragment: ParagraphFragmentRecord } | undefined {
  const line = fragment.lines.length === 1 ? fragment.lines[0]! : undefined;
  if (!line || line.drawings?.length || line.spans.some((span) => span.text.trim()))
    return undefined;
  return {
    width: 0,
    fragment: {
      ...fragment,
      box: { ...fragment.box, width: 0 },
      lines: [{ ...line, box: { ...line.box, x: fragment.box.x, width: 0 } }],
    },
  };
}

/**
 * Whether a frame box, in story space, starts below the sheet. A footer's flow ends
 * `storyDistance` above the sheet's bottom edge; a header's flow starts `storyDistance` below
 * the sheet's top edge.
 */
function pastSheetEdge(
  box: { readonly y: number },
  storyBottom: number,
  geometry: {
    readonly pageHeight?: number;
    readonly storyDistance?: number;
    readonly footer?: boolean;
  }
): boolean {
  const { pageHeight, storyDistance, footer } = geometry;
  if (storyDistance === undefined) return false;
  if (footer) return box.y - storyBottom >= storyDistance;
  return pageHeight !== undefined && storyDistance + box.y >= pageHeight;
}

/** Whether the story holds a frame this lane positions; cheap enough for every layout. */
export function hasStoryTextFrames(blocks: readonly OoxmlElement[]): boolean {
  return blocks.some((block) => block.kind === 'paragraph' && directFrame(block) !== undefined);
}

/**
 * Lay out the story without its text-anchored frames, then place each frame against its anchor.
 * Null when any frame falls outside this lane, so the caller keeps ordinary flow for all.
 */
export function placeStoryTextFrames(
  blocks: readonly OoxmlElement[],
  layout: {
    readonly story: (source: readonly OoxmlElement[]) => Flow;
    readonly frame: (paragraphs: readonly OoxmlElement[], width: number) => Flow;
  },
  geometry: {
    readonly contentWidth: number;
    readonly pageWidth?: number;
    readonly marginLeft?: number;
    readonly pageHeight?: number;
    readonly storyDistance?: number;
    readonly footer?: boolean;
  },
  overlapDecided = false
): Flow | null {
  const groups = textFrameGroups(blocks);
  if (!groups?.length) return null;
  const framed = new Set(groups.flatMap((group) => group.paragraphs.map((node) => node.id)));
  const ordinary = layout.story(blocks.filter((block) => !framed.has(block.id)));
  const width = Math.max(1, geometry.contentWidth);
  const marginLeft = geometry.marginLeft ?? 0;
  const pageWidth = geometry.pageWidth ?? width;
  const placed: ParagraphFragmentRecord[] = [];
  for (const group of groups) {
    const anchor = ordinary.blocks.find((block) => key(block) === group.anchorId);
    if (!anchor) return null;
    const sized = sizedFrame(group, layout.frame, width, overlapDecided);
    if (!sized) return null;
    const { frame, fragments, contentHeight } = sized;
    const height =
      frame.heightRule === 'exact'
        ? frame.height!
        : frame.heightRule === 'atLeast'
          ? Math.max(contentHeight, frame.height ?? 0)
          : contentHeight;
    const size = { width: frame.width, height };
    const column = { x: 0, y: 0, width, height: Number.MAX_SAFE_INTEGER };
    const origin = paragraphFrameOrigin(
      frame,
      {
        pageNumber: 1,
        page: { x: -marginLeft, y: Number.NEGATIVE_INFINITY, width: pageWidth, height: 0 },
        margin: column,
        text: { ...column, y: anchor.box.y },
      },
      size
    );
    const box = { ...origin, ...size };
    // The frame's height comes from its own lines, and it may end below the story's text: a
    // page number in larger runs than its anchor, or a frame offset down by `w:y`. The story
    // still reserves only the height of its own flow.
    const selfSized = frame.autoWidth && frame.wrap !== 'none';
    // A self-sized frame that would start past the sheet's edge could not be seen or reached,
    // so its story keeps ordinary flow. One that only ends past the edge stays, clipped by the
    // sheet.
    if (!overlapDecided && selfSized && pastSheetEdge(box, ordinary.bottom, geometry)) return null;
    // A frame over the story's own paragraph text would wrap it; that stays in ordinary flow.
    // A self-sized frame that wraps text keeps clear of it on every page, however long its
    // page numbers grow, and of the story's tables too, which it would also wrap.
    const content = selfSized
      ? ordinary.blocks
      : ordinary.blocks.filter((block) => block.kind === 'paragraph');
    const reach = selfSized
      ? selfSizedReach(box, fragments[0]!, frame, group.fields ?? { page: 0, other: 0 })
      : box;
    if (!overlapDecided && meetsOrdinaryContent(reach, content)) return null;
    for (const fragment of fragments) {
      const moved = translateParagraphFragment(fragment, origin.x, origin.y);
      placed.push(
        frame.heightRule === 'exact'
          ? { ...moved, outOfFlow: true, clipToBox: true, box }
          : { ...moved, outOfFlow: true }
      );
    }
  }
  const order = new Map(blocks.map((block, index) => [block.id, index]));
  const all = ordinary.blocks.concat(placed);
  if (all.some((block) => !order.has(key(block)))) return null;
  all.sort((a, b) => order.get(key(a))! - order.get(key(b))!);
  return { blocks: all, bottom: ordinary.bottom };
}

/**
 * Re-lay a header or footer story with its text-anchored frames placed, when it has any.
 * Returns whether the frames were placed, or undefined when the story has none.
 *
 * `overlapDecided` skips the check that a frame meets the story's text. A caller sets it when a
 * layout without a page context already admitted the frames, because a longer page number
 * widens its frame and must not move the story text on later pages.
 */
export function layoutStoryWithTextFrames(
  blocks: readonly OoxmlElement[],
  story: (source: readonly OoxmlElement[]) => Flow,
  frame: (paragraphs: readonly OoxmlElement[], width: number) => Flow,
  geometry: {
    readonly contentWidth: number;
    readonly pageWidth?: number;
    readonly marginLeft?: number;
    readonly pageHeight?: number;
    readonly storyDistance?: number;
    readonly footer?: boolean;
  },
  publish: (flow: Flow) => void,
  overlapDecided = false
): boolean | undefined {
  if (!hasStoryTextFrames(blocks)) return undefined;
  // The trial lays the story out without its frames; a refusal lays all of it out again.
  const placed = placeStoryTextFrames(blocks, { story, frame }, geometry, overlapDecided);
  publish(placed ?? story(blocks));
  return placed !== null;
}
