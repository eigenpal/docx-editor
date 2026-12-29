// A footer page number in a text frame, placed at a page offset beside a line of text.
//
// `w:framePr` (CT_FramePr, ECMA-376 Part 1 §17.3.1.11) with `w:hAnchor="page"` and a `w:x` keeps
// the frame at that distance from the sheet's left edge, and `w:vAnchor="text"` measures `w:y`
// from the next paragraph. That paragraph starts at its top border (`w:pBdr/w:top`, CT_Border,
// §17.3.1.42), so the number can cross the border while the text below it keeps its height.
//
// `w:wrap="around"` or `auto` (ST_Wrap, §17.18.104) lets the story's text use the room beside
// the frame. Text that ends before the frame stays in place. When the frame crosses the column
// of an anchor with a top border, the anchor's one line takes one passage beside the frame
// (`anchorBesideNumber`). The border takes that passage only in the modes where anchored objects
// wrap header and footer text (`headerFooterAnchorsWrapText`, from `w:compatSetting`,
// CT_CompatSetting, §17.15.3.4). In earlier modes the border keeps its full width.
// `w:wrap="none"` leaves the text and the border as they are.
//
// The story frame lane sizes and places the frame. This module admits two cases there: a number
// over the single top border of its anchor, and a number in a frame with a fixed `w:w`. The
// frame holds one page field, alone or with plain text on the same line, and is the only frame
// in the footer. A self-sized frame over the border may hold plain text alone. Each of these
// keeps the ordinary flow, because the text could move: text that reaches the frame, other
// alignments, right-to-left text, a field beside the frame, a table or drawing in the frame's
// band, and any other border or shading there.

import { pageFieldGrowth, type FrameFieldCount } from './frame-page-field-growth.ts';
import {
  paragraphFrameAttributes,
  translateParagraphFragment,
  type ParagraphFrame,
} from './paragraph-frame.ts';
import { paragraphIsRtl } from './rtl-paragraph.ts';
import type {
  BlockFragmentRecord,
  LayoutBox,
  ParagraphFragmentRecord,
} from './semantic-records.ts';

/** Points by which boxes may touch, for rounding in twips. */
const EDGE_SLACK = 0.01;

/**
 * The narrowest passage that text uses beside a frame in every compatibility mode, in points.
 * Mode 15 also uses passages from a quarter of an inch. This module uses one limit for every
 * mode, so text that a passage between the two would hold keeps the ordinary flow.
 */
const MIN_PASSAGE_PT = 72;

/** One word that no line can break: letters and digits of alphabets that break at spaces. */
const ONE_WORD = /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Nd}]+$/u;

/** Whether a frame sits at a page offset from its anchor, with its height left to its line. */
export function sitsAtPageOffset(frame: ParagraphFrame): boolean {
  return (
    (frame.wrap === 'around' || frame.wrap === 'auto' || frame.wrap === 'none') &&
    frame.horizontalAnchor === 'page' &&
    frame.verticalAnchor === 'text' &&
    frame.xAlign === undefined &&
    frame.heightRule === 'auto' &&
    frame.vSpace === 0
  );
}

/** One PAGE field (§17.16.5.44) and no other field, a page count included. */
export const holdsOnePageField = (fields: FrameFieldCount | undefined): boolean =>
  fields?.page === 1 && fields.other === 0 && !fields.totals;

/**
 * Whether this module covers the footer's only frame: a page number, or one line of plain text
 * in a self-sized frame that wraps text. `fragment` is the frame's own paragraph, for the
 * attributes its style supplies.
 */
export function framesOneNumber(
  frame: ParagraphFrame,
  fragment: ParagraphFragmentRecord,
  fields: FrameFieldCount | undefined
): boolean {
  // `w:yAlign` does not apply to a text-anchored frame here, and no evidence covers the pair.
  if (!sitsAtPageOffset(frame) || paragraphFrameAttributes(fragment.props)?.yAlign !== undefined)
    return false;
  if (holdsOnePageField(fields)) return true;
  if (!frame.autoWidth || frame.wrap === 'none' || fields?.page !== 0 || fields.other !== 0)
    return false;
  const text = fragment.lines[0]?.spans.map((span) => span.text).join('') ?? '';
  return text.trim() !== '' && !text.includes('\t');
}

/**
 * The room a number in a fixed `w:w` needs on every page, or undefined when the frame does not
 * hold it on one line. A longer number wraps inside the frame, away from the text beside it, so
 * the room includes that second line.
 */
export function fixedNumberReach(
  box: LayoutBox,
  fragment: ParagraphFragmentRecord,
  frame: ParagraphFrame,
  fields: FrameFieldCount
): LayoutBox | undefined {
  const line = fragment.lines[0];
  if (
    fragment.lines.length !== 1 ||
    !line ||
    line.drawings?.length ||
    fragment.marker ||
    fragment.borders?.length ||
    fragment.bottomBorder ||
    fragment.shading ||
    paragraphIsRtl(fragment.props)
  )
    return undefined;
  let right = line.contentX;
  for (const span of line.spans) right = Math.max(right, span.box.x + span.box.width);
  const used = right - line.contentX;
  const growth = pageFieldGrowth(line, fields);
  const room = line.box.width - Math.max(0, fragment.indent.firstLine);
  if (used > room + EDGE_SLACK || growth > room) return undefined;
  return {
    x: box.x - frame.hSpace,
    y: box.y,
    width: box.width + 2 * frame.hSpace,
    height: box.height + (used + growth > room ? line.box.height : 0),
  };
}

const sharesBand = (a: LayoutBox, b: LayoutBox): boolean =>
  a.y < b.y + b.height - EDGE_SLACK && b.y < a.y + a.height - EDGE_SLACK;

/** Whether nothing but a single top border decorates the paragraph. */
function onlySingleTopBorder(paragraph: ParagraphFragmentRecord): boolean {
  const borders = paragraph.borders ?? [];
  return (
    borders.length <= 1 &&
    borders.every((border) => border.side === 'top' && border.edge.val === 'single')
  );
}

/** Whether the paragraph is left-to-right text without a marker, a fill, or a bottom rule. */
const undecorated = (paragraph: ParagraphFragmentRecord): boolean =>
  !paragraph.marker &&
  !paragraph.bottomBorder &&
  !paragraph.shading &&
  !paragraph.shadingBox &&
  !paragraphIsRtl(paragraph.props) &&
  !paragraph.props.some((property) => property.localName === 'framePr');

/** A field beside the frame may show a longer result on another page. */
const holdsField = (line: ParagraphFragmentRecord['lines'][number]): boolean =>
  line.spans.some((span) => span.fieldAtom || span.projected);

/**
 * The frame's anchor paragraph as it lies beside the frame, or undefined when no rule here
 * decides it. The anchor keeps its identity when nothing about it changes: without a border,
 * with `w:wrap="none"`, or when the frame misses the paragraph or its column.
 *
 * Otherwise the anchor holds one line under a single top border, and the line takes one passage.
 * The border takes the same passage when `shortensBorder` is set, and else keeps its full width:
 *
 * - The passage before the frame, when it holds the whole line. The passage ends at the frame,
 *   less `w:hSpace`. Left-aligned text stays, and centered text (`w:jc`, CT_Jc, §17.3.1.13)
 *   centers in the passage.
 * - The passage after the frame, for one left-aligned word that is too wide for the passage
 *   before it.
 *
 * `reach` is the room the frame may need on any page. A caller passes it on the page that admits
 * the frame, and leaves it out on later pages, which keep that decision. Every other check reads
 * only what stays the same from page to page. The input records are never changed.
 */
export function anchorBesideNumber(
  anchor: BlockFragmentRecord | undefined,
  frame: ParagraphFrame,
  box: LayoutBox,
  shortensBorder: boolean,
  reach?: LayoutBox
): ParagraphFragmentRecord | undefined {
  if (anchor?.kind !== 'paragraph') return undefined;
  const [border] = anchor.borders ?? [];
  if (!border || frame.wrap === 'none') return anchor;
  const line = anchor.lines[0];
  if (
    anchor.lines.length !== 1 ||
    !line ||
    line.drawings?.length ||
    holdsField(line) ||
    !undecorated(anchor) ||
    !onlySingleTopBorder(anchor) ||
    anchor.spacing.before !== 0
  )
    return undefined;
  const top = border.box.y;
  const area = { ...line.box, y: top, height: line.box.y + line.box.height - top };
  const meets = sharesBand(box, area);
  // A frame that meets the text on some pages only would change its passage between them.
  if (reach && sharesBand(reach, area) !== meets) return undefined;
  const start = box.x - frame.hSpace;
  const end = box.x + box.width + frame.hSpace;
  const column = line.box.width;
  if (!meets || start >= column - EDGE_SLACK) return anchor;
  if (reach ? reach.x + reach.width <= EDGE_SLACK : end <= EDGE_SLACK) return anchor;
  if (
    start < 0 ||
    !sharesBand(box, line.box) ||
    line.box.x !== 0 ||
    Object.values(anchor.indent).some((value) => value !== 0)
  )
    return undefined;

  let right = line.contentX;
  for (const span of line.spans) right = Math.max(right, span.box.x + span.box.width);
  const used = right - line.contentX;
  const text = line.spans.map((span) => span.text).join('');
  const centered = anchor.alignment === 'center';
  // The evidence for centered text covers a frame that sizes itself.
  if (centered ? !frame.autoWidth || text.includes('\t') : anchor.alignment !== 'left')
    return undefined;
  if (used <= start + EDGE_SLACK)
    return start < MIN_PASSAGE_PT
      ? undefined
      : inPassage(anchor, 0, start, centered ? (start - column) / 2 : 0, shortensBorder);
  if (centered || !frame.autoWidth || !ONE_WORD.test(text)) return undefined;
  // A longer number moves the word right, so the word must fit after the widest one.
  if (reach && column - (reach.x + reach.width) < Math.max(used, MIN_PASSAGE_PT)) return undefined;
  return inPassage(anchor, end, Math.max(end, column), end, shortensBorder);
}

/**
 * The anchor with its line in one passage of its column, and its text moved. Its top border
 * takes the same passage when `shortensBorder` is set.
 */
function inPassage(
  anchor: ParagraphFragmentRecord,
  start: number,
  end: number,
  dx: number,
  shortensBorder: boolean
): ParagraphFragmentRecord {
  const line = anchor.lines[0]!;
  // The border keeps the reach past its text that the paragraph gave it on each side.
  const cut = line.box.width - (end - start);
  const moved = translateParagraphFragment(anchor, dx, 0).lines[0]!;
  const borders = anchor.borders!.map((border) => ({
    ...border,
    box: { ...border.box, x: border.box.x + start, width: Math.max(0, border.box.width - cut) },
  }));
  return {
    ...anchor,
    ...(shortensBorder ? { borders } : {}),
    lines: [{ ...moved, box: { ...line.box, x: start, width: end - start } }],
  };
}

/**
 * Whether the story's text has a known place beside a number that needs `reach`. Every line in
 * that band is left-aligned and ends before the frame, or the frame is outside the text column
 * on its left. `beside` is the anchor from `anchorBesideNumber`: a line in a passage of its own
 * is already clear of the frame.
 */
export function numberClearsText(
  reach: LayoutBox,
  anchorId: string | undefined,
  beside: ParagraphFragmentRecord | undefined,
  blocks: readonly BlockFragmentRecord[]
): boolean {
  if (!beside) return false;
  let anchored = false;
  for (const block of blocks) {
    const anchor = block.kind === 'paragraph' && block.paragraphId === anchorId;
    if (!anchor && !sharesBand(reach, block.box)) continue;
    if (anchor && beside !== block) {
      anchored = true;
      continue;
    }
    if (
      block.kind !== 'paragraph' ||
      block.alignment !== 'left' ||
      !undecorated(block) ||
      (anchor ? block.spacing.before !== 0 || !onlySingleTopBorder(block) : block.borders?.length)
    )
      return false;
    anchored ||= anchor;
    for (const line of block.lines) {
      if (!sharesBand(reach, line.box)) continue;
      if (line.drawings?.length || holdsField(line)) return false;
      for (const span of line.spans) {
        const { x, width } = span.box;
        const outside = reach.x + reach.width <= Math.min(0, x) + EDGE_SLACK;
        if (!outside && x + width > reach.x + EDGE_SLACK) return false;
      }
    }
  }
  return anchored;
}
