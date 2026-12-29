// Text frames in a header or footer story: the general lane, after the bounded ones.
//
// A `w:framePr` paragraph takes no room in the story. With `w:vAnchor="text"` it sits at its
// authored offset from the top of the next ordinary paragraph or table, or from the end of the
// story when none follows; with `page` or `margin` it keeps its place on the sheet. Horizontally
// it sits against the page, the margins or the column, with `w:xAlign` superseding `w:x`. The
// story's own text keeps its flow, so the frame never changes the height the header or footer
// reserves, except that a header frame on the sheet that keeps text off its sides
// (`w:wrap="notBeside"`) moves the lines it crosses below it. An empty frame paints nothing.
// Frame attributes from the paragraph's style merge with its own. A frame that
// does not wrap text (`w:wrap="none"`) may also size itself to its one line, align with
// `w:xAlign`, and hold fields, which is how page numbers sit beside a footer's text. A frame
// that wraps text around itself may do the same when it holds one line of inline content and
// stays clear of the story's own content. The form of that line does not matter: `7`, `vii`,
// `- 7 -` (`w:pgNumType/@w:fmt`, §17.6.12) and `Page 7 of 9` are sized and aligned alike.
// `footer-number-frame.ts` admits more footer cases, for a page number at a page offset, and
// `footer-margin-frame.ts` one for a lone centered frame at the top page margin.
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
import { lineBeforeCenteredFrame } from './centered-frame-line.ts';
import { meetsOrdinaryContent } from './header-positioned-frames.ts';
import { placeHeaderPictureFrame, type PictureFrameLayout } from './header-picture-frame.ts';
import { characterStyleFields } from './field-character-style.ts';
import { framesFooterAtTopMargin, isBareFrameLine } from './footer-margin-frame.ts';
import {
  anchorBesideNumber,
  fixedNumberReach,
  framesOneNumber,
  holdsOnePageField,
  numberClearsText,
  sitsAtPageOffset,
} from './footer-number-frame.ts';
import type { ExclusionZone } from './drawing-exclusion.ts';
import { hasStyleFrames } from './paragraph-frame-exclusion.ts';
import { cascadeParagraphFormatting, type StyleCascadeTable } from './style-cascade.ts';
import {
  exclusionZoneBox,
  notBesideFrameZone,
  storyFrameOrigins,
  storyTopOnSheet,
  type StoryFrameGeometry,
} from './story-frame-sheet.ts';

import {
  countFrameFields,
  pageFieldGrowth,
  type FrameFieldCount,
} from './frame-page-field-growth.ts';
import type {
  BlockFragmentRecord,
  LayoutBox,
  ParagraphFragmentRecord,
} from './semantic-records.ts';

const crosses = (a: LayoutBox, b: LayoutBox): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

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
/**
 * Fields a wrapping frame of fixed width may not hold, except one page field in a footer
 * (`footer-number-frame.ts`); a frame that sizes itself may hold any.
 */
const FIELDS = new Set(['fldChar', 'fldSimple', 'instrText']);

type Flow = { readonly blocks: BlockFragmentRecord[]; readonly bottom: number };
const key = (block: BlockFragmentRecord) =>
  block.kind === 'paragraph' ? block.paragraphId : block.tableId;

interface FrameGroup {
  readonly frame: ParagraphFrame;
  readonly paragraphs: readonly OoxmlElement[];
  /** The next ordinary block; undefined for frames after the story's last one. */
  readonly anchorId?: string;
  /**
   * The fields in the line of a frame that wraps text and sizes itself, or that holds a footer's
   * page number at a fixed width or without wrapping text.
   */
  readonly fields?: FrameFieldCount;
}

/**
 * The paragraph's frame: its own `w:framePr` over the one its style chain supplies. Direct
 * attributes override the style's one by one, so two paragraphs whose merged attributes agree
 * share a frame even when only one of them states them all (§17.3.1.11 groups adjacent
 * paragraphs by their frame properties; §17.7.2 resolves the style hierarchy). Undefined
 * when the paragraph is not a frame; null when its frame is outside this lane.
 */
export function frameOf(
  paragraph: OoxmlElement,
  styles: StyleCascadeTable | undefined
): ParagraphFrame | null | undefined {
  if (!styles) return readFrameOf(paragraph, undefined);
  // Tree nodes do not change, so a paragraph's frame holds for as long as its style table.
  let known = paragraphFramesByStyles.get(styles);
  if (!known) paragraphFramesByStyles.set(styles, (known = new WeakMap()));
  if (known.has(paragraph)) return known.get(paragraph);
  const frame = readFrameOf(paragraph, styles);
  known.set(paragraph, frame);
  return frame;
}

const paragraphFramesByStyles = new WeakMap<
  StyleCascadeTable,
  WeakMap<OoxmlElement, ParagraphFrame | null | undefined>
>();

function readFrameOf(
  paragraph: OoxmlElement,
  styles: StyleCascadeTable | undefined
): ParagraphFrame | null | undefined {
  const properties = frameProperties(paragraph, styles);
  return properties && readParagraphFrame(properties);
}

/** The `w:framePr` of the paragraph's style chain, then its own; null when it states two. */
function frameProperties(
  paragraph: OoxmlElement,
  styles: StyleCascadeTable | undefined
): Parameters<typeof readParagraphFrame>[0] | null | undefined {
  const nodes: readonly OoxmlNode[] = paragraph.children;
  const properties = nodes.find((child) => child.kind === 'paragraphProperties');
  const children: readonly OoxmlNode[] =
    properties?.kind === 'paragraphProperties' ? properties.children : [];
  const framed = children.filter(
    (child): child is OoxmlElement =>
      child.kind !== 'textValue' && child.namespaceUri === W && child.localName === 'framePr'
  );
  if (framed.length > 1) return null;
  const attributes: Record<string, string> = {};
  for (const attribute of framed[0]?.attributes ?? []) {
    if (attribute.namespaceUri !== W || Object.hasOwn(attributes, attribute.localName)) return null;
    attributes[attribute.localName] = attribute.value;
  }
  const inherited = styles
    ? cascadeParagraphFormatting(styles, properties).inheritedParagraphProperties.filter(
        (property) => property.localName === 'framePr'
      )
    : [];
  if (!framed.length && !inherited.length) return undefined;
  return [...inherited, ...(framed.length ? [{ localName: 'framePr', attributes }] : [])];
}

/**
 * Direct paragraph properties a self-sized frame beside the text may carry. Indents, spacing and
 * alignment shape the one line the frame shrinks to (`shrinkFrameLine` keeps the indents in
 * the frame's width); the pagination controls have no effect on a one-line frame. Borders,
 * shading, numbering and the like paint outside that line, so they keep the ordinary flow.
 */
const SELF_SIZED_PROPERTIES = new Set([
  'pStyle',
  'framePr',
  'jc',
  'tabs',
  'rPr',
  'ind',
  'spacing',
  'contextualSpacing',
  'widowControl',
  'keepNext',
  'keepLines',
  'snapToGrid',
  'suppressAutoHyphens',
  'suppressLineNumbers',
]);

/** Whether the paragraph's direct properties leave its frame's geometry to the frame itself. */
function plainFrameProperties(paragraph: OoxmlElement): boolean {
  const properties = paragraph.children.find((child) => child.kind === 'paragraphProperties');
  if (properties?.kind !== 'paragraphProperties') return true;
  return properties.children.every(
    (child) => child.namespaceUri === W && SELF_SIZED_PROPERTIES.has(child.localName)
  );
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

/**
 * Bounded text content and revisions, with fields when allowed. A frame paragraph without text,
 * such as an empty frame left beside a page number, is a frame too (§17.3.1.11 makes the
 * presence of `w:framePr` alone decide that): it paints nothing and takes no story room. Text of
 * spaces alone can still paint underline or highlight and stays selectable, so that frame keeps
 * the ordinary flow.
 */
function plainContent(paragraph: OoxmlElement, fields: boolean): boolean {
  const pending: OoxmlNode[] = [...paragraph.children];
  let count = 0;
  let text = false;
  let visible = false;
  while (pending.length) {
    const node = pending.pop()!;
    if (node.kind === 'textValue') {
      text ||= node.value.length > 0;
      visible ||= node.value.trim().length > 0;
      continue;
    }
    // A simple field shows its result even before the file caches one.
    visible ||= node.localName === 'fldSimple';
    if (++count > MAX_NODES || node.namespaceUri !== W) return false;
    if (node.kind !== 'paragraphProperties' && REFUSED.has(node.localName)) return false;
    if (!fields && FIELDS.has(node.localName)) return false;
    if (
      node.localName === 'br' &&
      node.attributes.some((item) => item.localName === 'type' && item.value !== 'textWrapping')
    )
      return false;
    // Run properties (`w:rPr`, CT_RPr, §17.3.2.28) hold only formatting, also from extension
    // namespaces such as ligature settings, and never content this lane refuses.
    if (node.kind !== 'paragraphProperties' && node.localName !== 'rPr')
      pending.push(...node.children);
  }
  return visible || !text;
}

/** Groups of adjacent frame paragraphs with equal properties, each with its anchor paragraph. */
function textFrameGroups(
  blocks: readonly OoxmlElement[],
  styles: StyleCascadeTable | undefined,
  footer: boolean
): readonly FrameGroup[] | null {
  type Open = { frame: ParagraphFrame; paragraphs: OoxmlElement[]; fields?: FrameFieldCount };
  const groups: Open[] = [];
  const anchored: FrameGroup[] = [];
  let open: Open | undefined;
  for (const block of blocks) {
    const frame = block.kind === 'paragraph' ? frameOf(block, styles) : undefined;
    if (frame === undefined) {
      // The next ordinary block, a paragraph or a table, anchors every group waiting for one.
      for (const group of groups.splice(0)) anchored.push({ ...group, anchorId: block.id });
      open = undefined;
      continue;
    }
    // `w:vAnchor` (ST_VAnchor, §17.18.100) may name the page or the margin as well as the text:
    // such a frame keeps its place on the sheet, whatever the story holds around it.
    if (!frame || frame.dropCap !== undefined) return null;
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
      characterStyleFields(block).length === 0;
    const sized = free || selfSized;
    // A frame of exact height (`w:hRule="exact"`, ST_HeightRule, §17.18.37) keeps its box
    // whatever its fields show, so a longer page number on a later page cannot reach the text.
    const held =
      selfSized ||
      (footer && free === frame.autoWidth && sitsAtPageOffset(frame) && plainFrameProperties(block))
        ? countFrameFields(block)
        : undefined;
    const number = !selfSized && holdsOnePageField(held);
    const fixedNumber = number && !free;
    const fields = sized || fixedNumber || frame.heightRule === 'exact';
    if (
      (!sized && (frame.autoWidth || frame.xAlign !== undefined)) ||
      frame.xAlign === 'inside' ||
      frame.xAlign === 'outside' ||
      !plainContent(block, fields)
    )
      return null;
    if (open && open.frame.token === frame.token) {
      // A page number at a fixed width is the only paragraph of its frame.
      if (fixedNumber || (open.fields && !frame.autoWidth)) return null;
      open.paragraphs.push(block);
    } else {
      open = {
        frame,
        paragraphs: [block],
        ...(held && (selfSized || number) ? { fields: held } : {}),
      };
      groups.push(open);
      if (groups.length + anchored.length > MAX_GROUPS) return null;
    }
  }
  // Frames after the last ordinary block keep their place from the end of the story.
  return [...anchored, ...groups];
}

/**
 * The one frame of a footer that sits at the top page margin (`footer-margin-frame.ts`), with
 * its anchor resolved to the margin. Undefined for every other story, and for a frame that holds
 * a field. `anchorsWrapText` limits it to the modes where footer objects move text.
 */
function topMarginFooterGroup(
  blocks: readonly OoxmlElement[],
  styles: StyleCascadeTable | undefined,
  geometry: StoryFrameGeometry
): FrameGroup | undefined {
  const block = blocks.length === 1 ? blocks[0]! : undefined;
  if (!geometry.footer || !geometry.anchorsWrapText || block?.kind !== 'paragraph')
    return undefined;
  const frame = frameOf(block, styles);
  if (
    !frame ||
    !framesFooterAtTopMargin(frameProperties(block, styles) ?? []) ||
    !plainFrameProperties(block) ||
    !plainContent(block, false)
  )
    return undefined;
  return { frame: { ...frame, verticalAnchor: 'margin' }, paragraphs: [block] };
}

/** Whether the paragraph's last cascaded `w:bidi` (CT_OnOff, §17.3.1.6) turns it on. */
function rightToLeft(fragment: ParagraphFragmentRecord): boolean {
  const bidi = fragment.props.filter((property) => property.localName === 'bidi').at(-1);
  return bidi !== undefined && !['0', 'false', 'off'].includes(bidi.attributes?.val ?? '');
}

/** Whether the paragraph's resolved indents (`w:ind`, CT_Ind, §17.3.1.12) move any line edge. */
function indented(fragment: ParagraphFragmentRecord): boolean {
  const { left, right, firstLine, hanging } = fragment.indent;
  return left !== 0 || right !== 0 || firstLine !== 0 || hanging !== 0;
}

/**
 * The frame's paragraphs laid out at the frame width. A frame without `w:w` shrinks to its one
 * line, the way a page number does, or to the widest of its paragraphs' single lines
 * (`stackedLines`); any other auto-width frame is refused.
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
  if (group.paragraphs.length > 1)
    return group.frame.wrap === 'none' ? stackedLines(group.frame, flow, storyWidth) : null;
  // Borders, shading or a list marker, direct or from a style, paint outside the one line the
  // frame shrinks to; a right-to-left paragraph (`w:bidi`, CT_OnOff, ECMA-376 Part 1 §17.3.1.6)
  // mirrors the indents it holds (`w:ind`, CT_Ind, §17.3.1.12). Neither is sized. A
  // right-to-left paragraph without indents has nothing to mirror: its one line shrinks to its
  // content, and the frame keeps its authored place (`w:framePr`, CT_FramePr, §17.3.1.11).
  const [fragment] = flow.fragments;
  if (
    fragment!.borders?.length ||
    fragment!.bottomBorder ||
    fragment!.shading ||
    fragment!.marker ||
    (rightToLeft(fragment!) && indented(fragment!))
  )
    return null;
  const fit = (candidate: typeof flow, width: number) =>
    shrinkFrameLine(candidate.fragments[0]!, width) ?? emptyFrame(candidate.fragments[0]!);
  let sized = flow;
  let fitted = fit(flow, storyWidth);
  if (!fitted && admitted) {
    // The story already placed this frame beside its text for every page. A page whose value
    // makes the line longer than the story width must not send the frame back to the flow, or
    // the story would change its height on that page only. The line stays one line, up to
    // the bound on its width; past that bound the page falls back, as it did before.
    const wide = laidOut(storyWidth * ADMITTED_LINE_WIDTHS);
    if (wide) {
      sized = wide;
      fitted = fit(wide, storyWidth * ADMITTED_LINE_WIDTHS);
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
 * A frame without `w:w` that does not wrap text (`w:wrap="none"`) and whose paragraphs each hold
 * one line, such as a title, a reference, and a date stacked in a footer. The frame is as wide as its widest line, and each paragraph aligns in
 * that width (`w:jc`, CT_Jc, §17.3.1.13). A paragraph with a border, shading, a list marker, or
 * mirrored indents, or one that wraps, refuses the group, as for a frame of one paragraph.
 */
function stackedLines(
  frame: ParagraphFrame,
  flow: { readonly fragments: readonly ParagraphFragmentRecord[]; readonly bottom: number },
  storyWidth: number
): {
  readonly frame: ParagraphFrame;
  readonly fragments: readonly ParagraphFragmentRecord[];
  readonly contentHeight: number;
} | null {
  const shrunk: { readonly width: number; readonly fragment: ParagraphFragmentRecord }[] = [];
  for (const fragment of flow.fragments) {
    if (
      fragment.borders?.length ||
      fragment.bottomBorder ||
      fragment.shading ||
      fragment.marker ||
      (rightToLeft(fragment) && indented(fragment))
    )
      return null;
    const line = shrinkFrameLine(fragment, storyWidth) ?? emptyFrame(fragment);
    if (!line) return null;
    shrunk.push(line);
  }
  const width = shrunk.reduce((widest, line) => Math.max(widest, line.width), 0);
  const fragments = shrunk.map(({ width: own, fragment }) => {
    const slack = width - own;
    const dx =
      fragment.alignment === 'center' ? slack / 2 : fragment.alignment === 'right' ? slack : 0;
    const placed = dx ? translateParagraphFragment(fragment, dx, 0) : fragment;
    return { ...placed, box: { ...fragment.box, x: 0, width } };
  });
  return { frame: { ...frame, width }, fragments, contentHeight: flow.bottom };
}

/** Whether any text of stacked frame lines, placed at `box`, meets the story's content. */
function stackedInkMeets(
  fragments: readonly ParagraphFragmentRecord[],
  box: LayoutBox,
  content: readonly BlockFragmentRecord[]
): boolean {
  return fragments.some((fragment) =>
    translateParagraphFragment(fragment, box.x, box.y).lines.some((line) =>
      line.spans.some((span) => span.text.trim() && meetsOrdinaryContent(span.box, content))
    )
  );
}

/**
 * The one line of a frame without `w:w`, laid out `layoutWidth` wide, shrunk to the frame it
 * sizes: as wide as the line's content with the paragraph's indents (`w:ind`, CT_Ind,
 * §17.3.1.12) on both sides, the first-line indent or hanging included. The frame's left edge
 * is x 0, and the line starts at its indent there, so alignment inside the frame has no slack.
 * Undefined for several lines, no measurable content, or a line that fills the width.
 */
function shrinkFrameLine(
  fragment: ParagraphFragmentRecord,
  layoutWidth: number
): { readonly width: number; readonly fragment: ParagraphFragmentRecord } | undefined {
  const line = fragment.lines.length === 1 ? fragment.lines[0]! : undefined;
  if (!line) return undefined;
  let right = Number.NEGATIVE_INFINITY;
  for (const span of line.spans) right = Math.max(right, span.box.x + span.box.width);
  for (const drawing of line.drawings ?? []) right = Math.max(right, drawing.advanceEnd);
  const content = right - line.contentX;
  const { firstLine, hanging } = fragment.indent;
  // The line box spans the paragraph between its left and right indents.
  const start = line.box.x + firstLine - hanging;
  const rightIndent = Math.max(0, layoutWidth - (line.box.x + line.box.width));
  const width = start + content + rightIndent;
  if (!Number.isFinite(content) || content <= 0 || start < 0 || width >= layoutWidth)
    return undefined;
  const dx = start - line.contentX;
  const moved = translateParagraphFragment(fragment, dx, 0);
  return {
    width,
    fragment: {
      ...moved,
      box: { ...fragment.box, x: 0, width },
      lines: [{ ...moved.lines[0]!, box: { ...line.box, x: start, width: content } }],
    },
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
export function hasStoryTextFrames(
  blocks: readonly OoxmlElement[],
  styles?: StyleCascadeTable
): boolean {
  return blocks.some((block) => block.kind === 'paragraph' && frameOf(block, styles) !== undefined);
}

/** A frame group laid out at its width, with its box in story coordinates. */
interface SizedGroup {
  readonly group: FrameGroup;
  readonly frame: ParagraphFrame;
  readonly fragments: readonly ParagraphFragmentRecord[];
  readonly size: { readonly width: number; readonly height: number };
}

function sizeGroups(
  groups: readonly FrameGroup[],
  layoutFrame: (paragraphs: readonly OoxmlElement[], width: number) => Flow,
  width: number,
  admitted: boolean
): readonly SizedGroup[] | null {
  const sized: SizedGroup[] = [];
  for (const group of groups) {
    const laid = sizedFrame(group, layoutFrame, width, admitted);
    if (!laid) return null;
    const { frame, fragments, contentHeight } = laid;
    const height =
      frame.heightRule === 'exact'
        ? frame.height!
        : frame.heightRule === 'atLeast'
          ? Math.max(contentHeight, frame.height ?? 0)
          : contentHeight;
    sized.push({ group, frame, fragments, size: { width: frame.width, height } });
  }
  return sized;
}

/** The frame's box, or undefined when its anchor or its place on the sheet is unknown. */
function groupBox(
  sized: SizedGroup,
  ordinary: Flow,
  geometry: StoryFrameGeometry
): LayoutBox | undefined {
  const { group, frame, size } = sized;
  // A frame after the story's last ordinary block has no next paragraph to anchor it, so it
  // keeps its offset from the end of the story.
  const anchor =
    group.anchorId === undefined
      ? undefined
      : ordinary.blocks.find((block) => key(block) === group.anchorId);
  if (group.anchorId !== undefined && !anchor) return undefined;
  const origins = storyFrameOrigins(
    frame,
    geometry,
    storyTopOnSheet(geometry, ordinary.bottom),
    anchor?.box.y ?? ordinary.bottom
  );
  return origins && { ...paragraphFrameOrigin(frame, origins, size), ...size };
}

/** Points by which a box may touch an edge it must not cross, for rounding in twips. */
const EDGE_SLACK = 0.01;

/**
 * Whether the frame's box leaves the sheet: across either side edge, or, for a frame anchored
 * to the page or the margin, above the top or below the bottom edge. Such a frame keeps the
 * ordinary flow rather than a place no reader can see. A frame may reach past the header or
 * footer margin; the body keeps its own lines there.
 */
function offSheet(
  box: LayoutBox,
  frame: ParagraphFrame,
  storyHeight: number,
  geometry: StoryFrameGeometry
): boolean {
  const slack = EDGE_SLACK;
  const { pageWidth, pageHeight } = geometry;
  if (pageWidth !== undefined) {
    const left = box.x + (geometry.marginLeft ?? 0);
    if (left < -slack || left + box.width > pageWidth + slack) return true;
  }
  const top = storyTopOnSheet(geometry, storyHeight);
  if (frame.verticalAnchor === 'text' || top === undefined || pageHeight === undefined)
    return false;
  return box.y + top < -slack || box.y + top + box.height > pageHeight + slack;
}

/**
 * A header frame anchored to the page or the margin that keeps text off both its sides: its
 * band moves the story lines it crosses below it. A footer's top follows its height, so a
 * footer frame of that kind takes no such part, and must keep clear of the story instead.
 * §17.18.104 describes `none` in the same words as `notBeside`, but a frame that wraps nothing
 * leaves the story's lines where they are, as this lane places it everywhere else.
 */
const pushesStory = (sized: SizedGroup, geometry: StoryFrameGeometry): boolean =>
  !geometry.footer && sized.frame.verticalAnchor !== 'text' && sized.frame.wrap === 'notBeside';

/**
 * Lay out the story without its frames, then place each frame against its anchor, the page or
 * the margin. Null when any frame falls outside this lane, so the caller keeps ordinary flow.
 */
export function placeStoryTextFrames(
  blocks: readonly OoxmlElement[],
  layout: {
    readonly story: (source: readonly OoxmlElement[], zones?: readonly ExclusionZone[]) => Flow;
    readonly frame: (paragraphs: readonly OoxmlElement[], width: number) => Flow;
    readonly styles?: StyleCascadeTable;
  },
  geometry: StoryFrameGeometry,
  overlapDecided = false
): Flow | null {
  const topMargin = topMarginFooterGroup(blocks, layout.styles, geometry);
  const groups = topMargin
    ? [topMargin]
    : textFrameGroups(blocks, layout.styles, geometry.footer === true);
  if (!groups?.length) return null;
  const framed = new Set(groups.flatMap((group) => group.paragraphs.map((node) => node.id)));
  const source = blocks.filter((block) => !framed.has(block.id));
  let ordinary = layout.story(source);
  const width = Math.max(1, geometry.contentWidth);
  const sizedGroups = sizeGroups(groups, layout.frame, width, overlapDecided);
  if (!sizedGroups) return null;
  if (topMargin && !isBareFrameLine(sizedGroups[0]!.fragments[0]!)) return null;
  // The bands of frames that move the story's lines; the story lays out again below them.
  const zones: ExclusionZone[] = [];
  for (const [index, sized] of sizedGroups.entries()) {
    if (!pushesStory(sized, geometry)) continue;
    const box = groupBox(sized, ordinary, geometry);
    if (!box) return null;
    const { group, frame } = sized;
    const id = group.paragraphs[0]!.id;
    zones.push(notBesideFrameZone(box, frame, id, group.anchorId ?? id, index, width));
  }
  if (zones.length) ordinary = layout.story(source, zones);
  const wrapZones = (geometry.wrapZones?.() ?? [])
    .filter((zone) => zone.sourceKind !== 'frame')
    .map(exclusionZoneBox);
  const placed: ParagraphFragmentRecord[] = [];
  for (const sized of sizedGroups) {
    const { group, frame, fragments } = sized;
    const box = groupBox(sized, ordinary, geometry);
    if (!box || (!overlapDecided && offSheet(box, frame, ordinary.bottom, geometry))) return null;
    // The frame's height comes from its own lines, and it may end below the story's text: a
    // page number in larger runs than its anchor, or a frame offset down by `w:y`. The story
    // still reserves only the height of its own flow.
    const selfSized = frame.autoWidth && frame.wrap !== 'none';
    // A self-sized frame that would start past the sheet's edge could not be seen or reached,
    // so its story keeps ordinary flow. One that only ends past the edge stays, clipped by the
    // sheet.
    const fixedNumber = !frame.autoWidth && group.fields !== undefined;
    const wraps = selfSized || fixedNumber;
    if (!overlapDecided && wraps && pastSheetEdge(box, ordinary.bottom, geometry)) return null;
    // A frame over the story's own paragraph text would wrap it; that stays in ordinary flow.
    // A self-sized frame that wraps text keeps clear of it on every page, however long its
    // page numbers grow, and of the story's tables too, which it would also wrap. A frame
    // that moved the story's lines below it already keeps clear of them.
    const content = wraps
      ? ordinary.blocks
      : ordinary.blocks.filter((block) => block.kind === 'paragraph');
    const reach = selfSized
      ? selfSizedReach(box, fragments[0]!, frame, group.fields ?? { page: 0, other: 0 })
      : fixedNumber
        ? fixedNumberReach(box, fragments[0]!, frame, group.fields!)
        : box;
    // Only the page that decides needs the room; later pages keep that decision.
    if (!reach && !overlapDecided) return null;
    const beside =
      geometry.anchorsWrapText &&
      selfSized &&
      sizedGroups.length === 1 &&
      group.anchorId !== undefined &&
      frame.horizontalAnchor === 'margin' &&
      frame.verticalAnchor === 'text' &&
      frame.xAlign === 'center' &&
      frame.vSpace === 0 &&
      wrapZones.length === 0
        ? lineBeforeCenteredFrame(ordinary.blocks, box, box.x - frame.hSpace, reach!.x)
        : undefined;
    if (beside) ordinary = { ...ordinary, blocks: [beside] };
    // A footer page number at a page offset may cross its anchor's top border, or keep a fixed
    // width, beside text whose place is known. The number may also move that text, and shorten
    // the border in the modes where anchored objects wrap header and footer text.
    const numbered =
      geometry.footer === true &&
      sizedGroups.length === 1 &&
      fragments.length === 1 &&
      framesOneNumber(frame, fragments[0]!, group.fields);
    const anchor = numbered
      ? ordinary.blocks.find((block) => key(block) === group.anchorId)
      : undefined;
    const numberReach =
      numbered && frame.wrap === 'none'
        ? selfSizedReach(box, fragments[0]!, frame, group.fields!)
        : reach;
    const placedAnchor = anchorBesideNumber(
      anchor,
      frame,
      box,
      geometry.anchorsWrapText === true,
      overlapDecided ? undefined : numberReach
    );
    // Another floating object may already narrow the line, so its passage is not certain.
    const besideNumber = placedAnchor !== anchor && wrapZones.length > 0 ? undefined : placedAnchor;
    const passage = besideNumber !== anchor ? besideNumber : undefined;
    if (reach && !overlapDecided && !pushesStory(sized, geometry)) {
      const clears = numberClearsText(numberReach!, group.anchorId, besideNumber, ordinary.blocks);
      // Stacked lines that wrap no text (`w:wrap="none"`, §17.3.1.11) keep clear of the story
      // by their own ink: a long first line may pass over the story's band, while the short
      // lines beside its text leave that text in place.
      const meets =
        group.paragraphs.length > 1 && frame.wrap === 'none'
          ? stackedInkMeets(fragments, box, content)
          : fixedNumber || meetsOrdinaryContent(reach, content);
      if (!beside && !clears && meets) return null;
      // A footer frame that keeps text off its sides would move the story lines its band
      // crosses, and with them the footer's top; that stays in ordinary flow.
      if (frame.wrap === 'notBeside' && frame.verticalAnchor !== 'text' && geometry.footer) {
        // Bands that only touch the story's edges leave it in place.
        const top = box.y - frame.vSpace;
        const bottom = box.y + box.height + frame.vSpace;
        if (top < ordinary.bottom - EDGE_SLACK && bottom > EDGE_SLACK) return null;
      }
      // A floating object that wraps the story's text would wrap the frame's text too. That
      // stays in ordinary flow; an object that wraps nothing may share the frame's band.
      if (wraps && wrapZones.some((zone) => crosses(reach, zone))) return null;
    }
    if (passage)
      ordinary = {
        ...ordinary,
        blocks: ordinary.blocks.map((block) => (block === anchor ? passage : block)),
      };
    for (const fragment of fragments) {
      const moved = translateParagraphFragment(fragment, box.x, box.y);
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
 * Returns whether the frames were placed, or undefined when the story has none. A header with one
 * picture frame has its own lane (`header-picture-frame.ts`), tried first.
 *
 * `overlapDecided` skips the check that a frame meets the story's text. A caller sets it when a
 * layout without a page context already admitted the frames, because a longer page number
 * widens its frame and must not move the story text on later pages.
 */
export function layoutStoryWithTextFrames(
  blocks: readonly OoxmlElement[],
  layout: {
    readonly story: (source: readonly OoxmlElement[], zones?: readonly ExclusionZone[]) => Flow;
    readonly frame: (paragraphs: readonly OoxmlElement[], width: number) => Flow;
    readonly pictureFrame?: PictureFrameLayout;
    readonly styles?: StyleCascadeTable;
  },
  geometry: StoryFrameGeometry,
  publish: (flow: Flow) => void,
  overlapDecided = false
): boolean | undefined {
  // The style chain is read only when some style defines a frame.
  const styles = layout.styles && hasStyleFrames(layout.styles) ? layout.styles : undefined;
  if (!hasStoryTextFrames(blocks, styles)) return undefined;
  const { story } = layout;
  // The trial lays the story out without its frames; a refusal lays all of it out again.
  const placed =
    placeHeaderPictureFrame(
      blocks,
      layout,
      geometry,
      (paragraph) => frameOf(paragraph, styles),
      overlapDecided
    ) ?? placeStoryTextFrames(blocks, { ...layout, styles }, geometry, overlapDecided);
  publish(placed ?? story(blocks));
  return placed !== null;
}
