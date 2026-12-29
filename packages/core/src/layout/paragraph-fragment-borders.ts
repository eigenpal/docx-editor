// The border rules one placed paragraph fragment draws, and the box they close.

import {
  drawsParagraphBorder,
  paragraphBorderExtentPt,
  paragraphBorderStrokeWidthPt,
} from './paragraph-style.ts';
import type { ParagraphBorderEdge, ParagraphBorders } from './paragraph-style.ts';
import type {
  LayoutBox,
  ParagraphBorderStrokeRecord,
  ParagraphBottomBorderRecord,
  ParagraphFragmentRecord,
} from './semantic-records.ts';

export interface ParagraphFragmentBorderInput {
  readonly borders: ParagraphBorders;
  /** The rule that opens the paragraph (`groupOpeningEdge`). */
  readonly topEdge: ParagraphBorderEdge | undefined;
  /** The bottom rule; undefined when the group continues below (`groupOpeningEdge`). */
  readonly closingEdge: ParagraphBorderEdge | undefined;
  /** The boundary with the paragraph above; undefined when this paragraph opens a group. */
  readonly boundaryAbove: GroupBoundary | undefined;
  /** The boundary with the paragraph below; undefined when this paragraph closes a group. */
  readonly boundaryBelow: GroupBoundary | undefined;
  /**
   * The paragraph above paints the same fill (`paragraphFillGroupKey`), so this fill runs up
   * through the space before. Defaults to whether the border group continues above.
   */
  readonly fillContinuesAbove?: boolean;
  /** As `fillContinuesAbove`, for the space after and the paragraph below. */
  readonly fillContinuesBelow?: boolean;
  /**
   * The bottom of the page's flow area. The space after need not fit on the page, so a fill
   * or a side rule that runs through it stops here instead of in the margin.
   */
  readonly flowBottomLimit?: number;
  readonly inFrame: boolean;
  readonly isLast: boolean;
  readonly fragmentIndex: number;
  /** Top rule and gap reserved above this fragment's first line (0 on continuations). */
  readonly topExtent: number;
  readonly appliedAfter: number;
  /** Fragment top: the first line's top less space before and the top rule. */
  readonly top: number;
  readonly linesTop: number;
  readonly linesBottom: number;
  readonly regionX: number;
  readonly indentLeft: number;
  readonly available: number;
  /** How far the box reaches past the text column on each side (`paragraphBoxOutdent`). */
  readonly outdent?: { readonly left: number; readonly right: number };
  /**
   * False for a fragment that paints no rule at all. The empty line in front of a leading
   * page break is one: its paragraph's rules frame the text after the break.
   */
  readonly drawn: boolean;
}

export interface ParagraphFragmentBorders {
  readonly strokes: ParagraphBorderStrokeRecord[];
  readonly bottomBorder: ParagraphBottomBorderRecord | undefined;
  readonly contentTop: number;
  readonly contentBottom: number;
  readonly boxLeft: number;
  readonly boxWidth: number;
  /** The area paragraph shading (`w:shd`) fills; see `paragraphFillBox`. */
  readonly fillBox: LayoutBox;
  /** Where the flow continues after the fragment: below its closing rule and space after. */
  readonly bottom: number;
  readonly height: number;
  readonly undrawn: UndrawnBorderFields;
}

type UndrawnBorderFields = Pick<ParagraphFragmentRecord, 'undrawnBorderSpace'>;

/** A boundary inside a border group: two adjacent paragraphs that share one box. */
export interface GroupBoundary {
  /** The rule on the boundary, with the space below it. */
  readonly rule: ParagraphBorderEdge | undefined;
  /** The space above the rule, in points. It stays when the boundary has no rule. */
  readonly gapAbovePt: number;
}

/**
 * The boundary between two joined paragraphs, from the `w:between` edge (CT_Border, ECMA-376
 * Part 1 §17.3.1.5) of each one.
 *
 * Observed exception: §17.3.1.5 gives the between border only to paragraphs whose borders are
 * all identical, and says that its `w:space` is ignored. Measured output joins paragraphs whose
 * `w:between` differs. The paragraph above supplies the rule and the space below it. The
 * paragraph below supplies the space above the rule. An omitted edge supplies nothing.
 */
export function groupBoundary(
  above: ParagraphBorderEdge | undefined,
  below: ParagraphBorderEdge | undefined
): GroupBoundary {
  return { rule: above, gapAbovePt: below?.spacePt ?? 0 };
}

/**
 * The record field for the space that opens or closes a fragment without a rule: a `none` edge
 * (`ParagraphBorderEdge.val`), or the space above a group boundary that draws no rule.
 * Pass the edges on a side only when the fragment ends its paragraph there.
 */
export function undrawnBorderFields(
  above: ParagraphBorderEdge | undefined,
  closing: ParagraphBorderEdge | undefined,
  boundaryBelow: GroupBoundary | undefined
): UndrawnBorderFields {
  const space = (edge: ParagraphBorderEdge | undefined): number =>
    edge && !drawsParagraphBorder(edge) ? edge.spacePt : 0;
  const boundaryGap =
    boundaryBelow && !drawsParagraphBorder(boundaryBelow.rule) ? boundaryBelow.gapAbovePt : 0;
  const undrawnBorderSpace = {
    above: space(above),
    below: closing ? space(closing) : boundaryGap,
  };
  return undrawnBorderSpace.above || undrawnBorderSpace.below ? { undrawnBorderSpace } : {};
}

/**
 * How much further than `w:space` a left or right rule sits from the text, in points: a
 * constant 28 twips, whatever the rule width, the space, the indent or the font size.
 */
const SIDE_RULE_OFFSET_PT = 1.4;

/**
 * The area paragraph shading (`w:shd`, ECMA-376 §17.3.1.31, `CT_Shd`) fills.
 *
 * Vertically it runs from the top rule to the bottom or `between` rule, so the `w:space`
 * padding of a `w:pBdr` edge (§17.3.1.24, `CT_PBdr`) is shaded. The caller extends it through
 * the space before and after when the neighbour paints the same fill, so a group reads as one
 * fill without white bands between its paragraphs.
 *
 * Horizontally it reaches past the text column by the same 28 twips the side rules keep, on a
 * side without a rule. A right rule takes the fill out to the rule. A left rule takes it out
 * only when the paragraph also has a right rule: a left bar alone stands apart from the fill,
 * with its `w:space` left unshaded.
 */
export function paragraphFillBox(input: {
  readonly borders: ParagraphBorders;
  readonly columnLeft: number;
  readonly columnRight: number;
  /** The outer edge of the left rule (`columnLeft` without one). */
  readonly boxLeft: number;
  /** The outer edge of the right rule (`columnRight` without one). */
  readonly boxRight: number;
  readonly top: number;
  readonly bottom: number;
}): LayoutBox {
  const { borders, columnLeft, columnRight } = input;
  const leftReach =
    borders.left && borders.right ? columnLeft - input.boxLeft : SIDE_RULE_OFFSET_PT;
  const rightReach = borders.right ? input.boxRight - columnRight : SIDE_RULE_OFFSET_PT;
  return {
    x: columnLeft - leftReach,
    y: input.top,
    width: Math.max(columnRight - columnLeft + leftReach + rightReach, 0),
    height: Math.max(input.bottom - input.top, 0),
  };
}

/**
 * The rule that opens a paragraph: its top rule, or the `w:between` rule (§17.3.1.5) when it
 * continues a border group.
 *
 * The between rule is "located at the bottom of each paragraph with an identical following
 * paragraph, taking into account any space after": below the space after of the paragraph
 * above, with a space above it (`groupOpeningGapPt`) and a space below it (`groupBoundary`).
 * The fragment of the paragraph below holds the rule and both spaces, so when the group breaks
 * across pages the rule opens the next page with that paragraph, and the space above it drops
 * there as a space before does.
 */
export function groupOpeningEdge(
  boundary: GroupBoundary | undefined,
  borders: ParagraphBorders
): ParagraphBorderEdge | undefined {
  return boundary ? boundary.rule : borders.top;
}

/** The space above the rule on a group boundary; 0 for a paragraph that opens its group. */
export function groupOpeningGapPt(boundary: GroupBoundary | undefined): number {
  return boundary?.gapAbovePt ?? 0;
}

/** The flow height above the first line for the opening rule, its spaces included. */
export function groupOpeningExtentPt(
  boundary: GroupBoundary | undefined,
  borders: ParagraphBorders
): number {
  return paragraphBorderExtentPt(groupOpeningEdge(boundary, borders)) + groupOpeningGapPt(boundary);
}

/**
 * The `w:bar` rule beside a paragraph's lines, `w:space` left of the text. It runs the text
 * only and adds no flow height.
 */
export function paragraphBarStroke(
  bar: ParagraphBorderEdge,
  textLeft: number,
  linesTop: number,
  linesBottom: number
): ParagraphBorderStrokeRecord {
  const stroke = paragraphBorderStrokeWidthPt(bar);
  return {
    side: 'bar',
    edge: bar,
    box: {
      x: textLeft - bar.spacePt - stroke,
      y: linesTop,
      width: stroke,
      height: Math.max(linesBottom - linesTop, 0),
    },
  };
}

/** A solid band of a shadowed edge's colour and width; it carries no shadow itself. */
function shadowBand(edge: ParagraphBorderEdge): ParagraphBorderEdge {
  const { shadow: _shadow, ...rest } = edge;
  return { ...rest, val: 'single' };
}

export function paragraphFragmentBorders(
  input: ParagraphFragmentBorderInput
): ParagraphFragmentBorders {
  const { topEdge, closingEdge, boundaryBelow, isLast, top } = input;
  const continuesAbove = input.boundaryAbove !== undefined;
  const continuesBelow = boundaryBelow !== undefined;
  const { linesTop, linesBottom, regionX, indentLeft, available, appliedAfter } = input;
  const borders: ParagraphBorders = input.drawn ? input.borders : {};
  const strokes: ParagraphBorderStrokeRecord[] = [];
  let bottomBorder: ParagraphBottomBorderRecord | undefined;
  let contentTop = linesTop;
  let contentBottom = linesBottom;
  // THE FOUR EDGES ARE ONE BOX. The side rules sit outside the text column by their own
  // `w:space`, so a top rule drawn only across the column stops short of them and the
  // frame reads as two horizontal rules with two detached vertical bars beside it —
  // which is what a callout looked like. Layout closes the rectangle, so the horizontal
  // rules span from the left rule's outer edge to the right rule's.
  // Stroke thickness uses the inflated compound band for `double`/etc. so thin authored
  // doubles still publish a box paint can draw as two lines (shared with table borders).
  // The fill box keeps the frame's width even when this fragment draws no rule.
  const frame = input.borders;
  const leftStroke = frame.left ? paragraphBorderStrokeWidthPt(frame.left) : 0;
  const rightStroke = frame.right ? paragraphBorderStrokeWidthPt(frame.right) : 0;
  const columnLeft = regionX + indentLeft - (input.outdent?.left ?? 0);
  const columnRight = regionX + indentLeft + available + (input.outdent?.right ?? 0);
  const boxLeft = frame.left
    ? columnLeft - frame.left.spacePt - SIDE_RULE_OFFSET_PT - leftStroke
    : columnLeft;
  const boxRight = frame.right
    ? columnRight + frame.right.spacePt + SIDE_RULE_OFFSET_PT + rightStroke
    : columnRight;
  const boxWidth = Math.max(boxRight - boxLeft, 0);
  let topDrawn = false;
  let contentTopRule = 0;
  let topStrokeWidth = 0;
  if (input.drawn && input.topExtent > 0 && topEdge) {
    const topStroke = paragraphBorderStrokeWidthPt(topEdge);
    // A `w:between` rule opens the fragment, above the space before (§17.3.1.5).
    // Above it, whatever of `topExtent` the rule and its space leave: the `w:space` above a
    // `w:between` rule, which the caller drops at the top of a page (`groupOpeningGapPt`).
    const ruleY = continuesAbove
      ? top + Math.max(input.topExtent - paragraphBorderExtentPt(topEdge), 0)
      : linesTop - topEdge.spacePt - topStroke;
    topDrawn = true;
    contentTopRule = ruleY;
    topStrokeWidth = topStroke;
    if (drawsParagraphBorder(topEdge)) {
      strokes.push({
        side: continuesAbove ? 'between' : 'top',
        edge: topEdge,
        box: { x: boxLeft, y: ruleY, width: boxWidth, height: topStroke },
      });
    }
    contentTop = ruleY;
  }
  // Inside a text frame the paragraph's space after lies INSIDE the frame, above its
  // bottom edge, and layout draws a bottom border at that edge: below the spacing, not
  // below the text. A contents heading framed with `w:after="2200"` and a bottom rule
  // shows its rule 110pt under the heading, just above the entries. A free paragraph
  // keeps the rule under its text and its space after below the rule.
  const drawnClosing = input.drawn ? closingEdge : undefined;
  const afterInsideBorder =
    input.inFrame && drawsParagraphBorder(drawnClosing) && !continuesBelow ? appliedAfter : 0;
  if (isLast && drawnClosing) {
    const closeStroke = paragraphBorderStrokeWidthPt(drawnClosing);
    const ruleY = linesBottom + afterInsideBorder + drawnClosing.spacePt;
    const box = { x: boxLeft, y: ruleY, width: boxWidth, height: closeStroke };
    // A paragraph that continues a group below closes with no rule: the `w:between` rule
    // opens the paragraph after it (`groupOpeningEdge`).
    if (drawsParagraphBorder(drawnClosing)) {
      strokes.push({ side: 'bottom', edge: drawnClosing, box });
      bottomBorder = { edge: drawnClosing, box };
    }
    contentBottom = ruleY + closeStroke;
    // The shadow is a band of the rule's width below it, from inside the left rule to the end
    // of the right shadow band.
    if (drawnClosing.shadow) {
      const right = boxRight + (borders.right?.shadow ? rightStroke : 0);
      strokes.push({
        side: 'bottom',
        edge: shadowBand(drawnClosing),
        box: {
          x: boxLeft + leftStroke,
          y: contentBottom,
          width: right - boxLeft - leftStroke,
          height: closeStroke,
        },
      });
      contentBottom += closeStroke;
    }
  }
  const afterBelowBorder = appliedAfter - afterInsideBorder;
  const height = Math.max(contentBottom + afterBelowBorder - top, 0);
  // Side rules run the height of the bordered block, and inside a group they run THROUGH
  // the inter-paragraph gap so the box reads as one outline rather than a ladder.
  const sideTop = continuesAbove && input.fragmentIndex === 0 ? top : contentTop;
  // They stop at the bottom of the page's flow area, as the fill does.
  const sideBottom =
    continuesBelow && isLast
      ? Math.max(contentBottom, Math.min(top + height, input.flowBottomLimit ?? Infinity))
      : contentBottom;
  const sideHeight = Math.max(sideBottom - sideTop, 0);
  const sideBox = (x: number, width: number): LayoutBox => ({
    x,
    y: sideTop,
    width,
    height: sideHeight,
  });
  if (borders.left) {
    strokes.push({ side: 'left', edge: borders.left, box: sideBox(boxLeft, leftStroke) });
  }
  if (borders.right) {
    const x = columnRight + borders.right.spacePt + SIDE_RULE_OFFSET_PT;
    strokes.push({ side: 'right', edge: borders.right, box: sideBox(x, rightStroke) });
    // The right shadow band runs outside the rule, from under the top rule to the bottom band.
    if (borders.right.shadow) {
      const shadowTop = topDrawn ? contentTopRule + topStrokeWidth : sideTop;
      strokes.push({
        side: 'right',
        edge: shadowBand(borders.right),
        box: {
          x: x + rightStroke,
          y: shadowTop,
          width: rightStroke,
          height: Math.max(sideBottom - shadowTop, 0),
        },
      });
    }
  }
  // `w:bar` is the change-bar rule beside the paragraph. It belongs to the paragraph, not
  // to the block, so it neither opens nor closes with the group.
  if (borders.bar) {
    strokes.push(paragraphBarStroke(borders.bar, regionX + indentLeft, linesTop, linesBottom));
  }
  const fillAbove = input.fillContinuesAbove ?? continuesAbove;
  const fillBelow = input.fillContinuesBelow ?? continuesBelow;
  const fillBox = paragraphFillBox({
    borders: frame,
    columnLeft,
    columnRight,
    boxLeft,
    boxRight,
    top: fillAbove && input.fragmentIndex === 0 ? top : contentTop,
    bottom:
      fillBelow && isLast
        ? Math.max(contentBottom, Math.min(top + height, input.flowBottomLimit ?? Infinity))
        : contentBottom,
  });
  return {
    strokes,
    bottomBorder,
    contentTop,
    contentBottom,
    boxLeft,
    boxWidth,
    fillBox,
    bottom: contentBottom + afterBelowBorder,
    height,
    undrawn: undrawnBorderFields(
      topDrawn ? topEdge : undefined,
      isLast ? drawnClosing : undefined,
      isLast ? boundaryBelow : undefined
    ),
  };
}
