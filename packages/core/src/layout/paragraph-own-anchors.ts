import { DRAWING, paragraphContentFlags } from '../store/package/paragraph-content-flags.ts';
// The anchors a paragraph break synthesizes wrap for from its own text, by wrap kind, and
// the page-fit bottom of the wrapping anchors each line holds.
//
// Page fit (`wrappedAnchorsEndAtBottomMargin`), in three steps across the body flow:
// - placement lifts an object that can end at the margin (`wrappedParagraphAnchorBottomTop`);
// - `createOwnAnchorPageFit` tells the flow when an object still crosses, so its line moves to
//   the next column, or the page ends after a line already at the top;
// - each fragment publishes the anchors its lines hold, framed by its own top
//   (`fragmentAnchorFrame`), so a moved object travels with its line.
//
// DOM-free. The break-time wrap synthesis follows the published records: a drawing the display
// mode resolves away publishes no record, so it reserves no line top and carves no hole.

import { layoutBoxBottomBelowExtentTop, layoutBoxSize } from './turned-float-layout.ts';
import type { OoxmlNode } from '../store/package/ooxml-tree.ts';
import {
  anchoredDrawingAtomsInParagraph,
  drawingModelOffsetsInParagraph,
  measureInlineDrawing,
  resolveAnchoredDrawingPosition,
  type InlineDrawingLayoutContext,
} from './drawing-layout.ts';
import { wrapsText } from './anchor-content-top.ts';
import { holdsOnlyPageBreak, type PendingLine } from './pending-line.ts';
import type { DrawingProjection } from '../store/package/drawing-projection.ts';
import type { BodyAnchorFrameBase } from './body-flow-helpers.ts';
import { textSizedProjection } from './textbox-placement.ts';
import type { TextboxStoryLayouter } from './inline-textbox-flow.ts';
import { revisionMarkupHidesDrawing } from './revision-markup-projection.ts';
import {
  revisionsVisible,
  type RevisionAuthorFilter,
  type RevisionDisplayMode,
} from './revision-projection.ts';

export interface ParagraphOwnAnchorStarts {
  /** Model offsets of the `wp:wrapTopAndBottom` anchors. */
  readonly topAndBottom: ReadonlySet<number>;
  /**
   * The subset of {@link topAndBottom} whose band a `paragraph` frame places at a zero or
   * positive offset. That band starts from the paragraph's top, not from the anchor line, so it
   * can reach earlier lines. A band above the paragraph's top is left out.
   */
  readonly paragraphFramedTopAndBottom: ReadonlySet<number>;
  /** Model offsets of the anchors that wrap text beside them (square, tight, through). */
  readonly wrap: ReadonlySet<number>;
  /**
   * Whether the paragraph has wrapping anchors, and each one is a square or top-and-bottom
   * drawing that a `paragraph` frame places at a zero or positive offset (`wp:positionV`,
   * CT_PosV, ECMA-376 Part 1, §20.4.2.11). Clearance of the paragraph mark moves none of them.
   */
  readonly allFromParagraphTop: boolean;
}

const NO_STARTS: ParagraphOwnAnchorStarts = Object.freeze({
  topAndBottom: new Set<number>(),
  paragraphFramedTopAndBottom: new Set<number>(),
  wrap: new Set<number>(),
  allFromParagraphTop: false,
});

/**
 * A remainder re-broken on a later page (`startOffset`) holds only the anchors in its own text.
 * A float anchored before it stays with the earlier lines; its band reaches this page only
 * through the zones the page publishes.
 */
export function paragraphOwnAnchorStarts(options: {
  readonly paragraph: OoxmlNode;
  readonly drawingLayout: InlineDrawingLayoutContext | undefined;
  readonly startOffset: number;
  readonly displayMode: RevisionDisplayMode;
  readonly revisionAuthorFilter: RevisionAuthorFilter | undefined;
}): ParagraphOwnAnchorStarts {
  if (!options.drawingLayout || !(paragraphContentFlags(options.paragraph) & DRAWING))
    return NO_STARTS;
  const topAndBottom = new Set<number>();
  const paragraphFramedTopAndBottom = new Set<number>();
  const wrap = new Set<number>();
  let allFromParagraphTop = true;
  const offsets = drawingModelOffsetsInParagraph(options.paragraph);
  const { displayMode, revisionAuthorFilter } = options;
  for (const atom of anchoredDrawingAtomsInParagraph(options.paragraph, options.drawingLayout)) {
    if (
      !revisionsVisible(atom.revisions, displayMode, revisionAuthorFilter) ||
      revisionMarkupHidesDrawing(atom.revisions, displayMode, revisionAuthorFilter)
    )
      continue;
    const kind = atom.projection.wrap;
    if (kind === 'inline' || kind === 'behind' || kind === 'inFront') continue;
    const modelStart = offsets.get(atom.atomId);
    if (modelStart === undefined || modelStart < options.startOffset) continue;
    const vertical = atom.projection.position?.vertical;
    const fromParagraphTop =
      vertical?.relativeFrom === 'paragraph' &&
      vertical.align === null &&
      (vertical.offsetEmu ?? 0) >= 0;
    if (
      !fromParagraphTop ||
      atom.projection.anchor?.simplePos ||
      (kind !== 'square' && kind !== 'topAndBottom')
    )
      allFromParagraphTop = false;
    if (kind !== 'topAndBottom') {
      wrap.add(modelStart);
      continue;
    }
    topAndBottom.add(modelStart);
    if (fromParagraphTop) paragraphFramedTopAndBottom.add(modelStart);
  }
  return {
    topAndBottom,
    paragraphFramedTopAndBottom,
    wrap,
    allFromParagraphTop: allFromParagraphTop && wrap.size + topAndBottom.size > 0,
  };
}

/** The range, height, and content of a broken line, as the page-fit rule reads it. */
type AnchorLine = Pick<PendingLine, 'start' | 'end' | 'height'> & Partial<PageBreakLine>;
type PageBreakLine = Pick<PendingLine, 'pageBreakAfter' | 'drawings' | 'spans'>;

/** The display and story inputs that select a paragraph's own page-fit anchors. */
export interface OwnAnchorScope {
  readonly drawingLayout: InlineDrawingLayoutContext | undefined;
  readonly displayMode: RevisionDisplayMode;
  readonly revisionAuthorFilter: RevisionAuthorFilter | undefined;
  readonly layoutTextboxStory: TextboxStoryLayouter | undefined;
}

interface OwnAnchor {
  readonly start: number;
  readonly frame: 'paragraph' | 'line';
  readonly projection: DrawingProjection;
}

/** Points a bottom may pass the margin by and still count as ending on it (float rounding). */
const BOTTOM_TOLERANCE = 0.01;

/**
 * The objects that `wrappedAnchorsEndAtBottomMargin` applies to: visible, published objects
 * that wrap text and take their vertical position from their paragraph or line. The same
 * filters as publishing, so a hidden or resolved-away object never moves a line.
 */
function ownPageFitAnchors(paragraph: OoxmlNode, scope: OwnAnchorScope): readonly OwnAnchor[] {
  const { drawingLayout, displayMode, revisionAuthorFilter } = scope;
  if (!drawingLayout) return [];
  const offsets = drawingModelOffsetsInParagraph(paragraph);
  if (offsets.size === 0) return [];
  const anchors: OwnAnchor[] = [];
  for (const atom of anchoredDrawingAtomsInParagraph(paragraph, drawingLayout)) {
    const start = offsets.get(atom.atomId);
    const frame = atom.projection.position?.vertical.relativeFrom;
    if (
      start === undefined ||
      (frame !== 'paragraph' && frame !== 'line') ||
      atom.projection.hidden ||
      atom.projection.anchor?.simplePos ||
      !wrapsText(atom.projection.wrap) ||
      !revisionsVisible(atom.revisions, displayMode, revisionAuthorFilter) ||
      revisionMarkupHidesDrawing(atom.revisions, displayMode, revisionAuthorFilter)
    )
      continue;
    const projection = textSizedProjection(atom.projection, scope.layoutTextboxStory);
    anchors.push({ start, frame, projection });
  }
  return anchors;
}

const onLine = (start: number, line: AnchorLine, lastLine: boolean): boolean =>
  start >= line.start && (start < line.end || (lastLine && start === line.end));

/**
 * The space after (`w:spacing`, CT_Spacing, ECMA-376 Part 1, §17.3.1.33) that must also fit
 * between a line and its lifted object. It counts for a paragraph that holds one square or
 * tight object (`wp:wrapSquare`, CT_WrapSquare, §20.4.2.17; `wp:wrapTight`, CT_WrapTight,
 * §20.4.2.19) at a `paragraph` offset (`wp:positionV`, CT_PosV, §20.4.2.11), then only a page
 * break (`w:br`, CT_Br, §17.3.3.1). Every other line needs only its own height.
 */
function spaceAfterBelowLift(
  paragraph: OoxmlNode,
  anchors: readonly OwnAnchor[],
  line: AnchorLine,
  lastLine: boolean,
  spaceAfter: () => number
): number {
  const { pageBreakAfter, drawings, spans } = line;
  if (!pageBreakAfter || !drawings || !spans || !lastLine || line.start !== 0) return 0;
  const [anchor] = anchors;
  if (
    !anchor ||
    anchor.start !== 0 ||
    anchor.frame !== 'paragraph' ||
    anchor.projection.position?.vertical.align !== null ||
    (anchor.projection.wrap !== 'square' && anchor.projection.wrap !== 'tight') ||
    drawingModelOffsetsInParagraph(paragraph).size !== 1 ||
    !holdsOnlyPageBreak({ pageBreakAfter, drawings, spans })
  )
    return 0;
  return spaceAfter();
}

/** Where one paragraph's lines meet `wrappedAnchorsEndAtBottomMargin`. */
export interface OwnAnchorPageFit {
  /**
   * Whether an object the line anchors still crosses the bottom margin where it publishes
   * when the line sits at `lineY` in a paragraph whose anchors publish against `paragraphY()`
   * (read only for a line that holds such an object).
   * Placement already moved up every object that can end at the margin
   * (`wrappedParagraphAnchorBottomTop`), so a crossing object cannot end there without rising
   * above its line: the line moves to the next page, and an object that still crosses the
   * margin there ends the page. `opening` is the space and top border between `lineY` and
   * the line's text, which a first line's frame starts above: the line still ends below them.
   */
  crosses(
    line: AnchorLine,
    lastLine: boolean,
    paragraphY: () => number,
    lineY: number,
    opening?: number
  ): boolean;
  /**
   * {@link crosses} for a line that can still move to the next column or page: the lifted
   * object must also leave room for the space after a page break line (`spaceAfterBelowLift`).
   */
  readonly moves: OwnAnchorPageFit['crosses'];
}

/** The page-fit test for one body paragraph, in modern modes only. */
export function createOwnAnchorPageFit(
  paragraph: OoxmlNode,
  scope: OwnAnchorScope & {
    readonly frameBase: () => BodyAnchorFrameBase;
    readonly column: () => { readonly x: number; readonly width: number };
    /** The space after that the paragraph applies. */
    readonly spaceAfter: () => number;
  }
): OwnAnchorPageFit {
  const anchors = ownPageFitAnchors(paragraph, scope);
  if (anchors.length === 0) return { crosses: () => false, moves: () => false };
  const crossesWith =
    (closing: (line: AnchorLine, lastLine: boolean) => number): OwnAnchorPageFit['crosses'] =>
    (line, lastLine, paragraphY, lineY, opening = 0) => {
      if (!anchors.some((anchor) => onLine(anchor.start, line, lastLine))) return false;
      const frameBase = scope.frameBase();
      if (frameBase.wrappedParagraphAnchorBottom !== 'margin') return false;
      const { x, width } = scope.column();
      const top = paragraphY();
      const box = (y: number) => ({ x, y, width, height: line.height });
      const lineHeight = line.height + opening + closing(line, lastLine);
      for (const anchor of anchors) {
        if (!onLine(anchor.start, line, lastLine)) continue;
        const resolved = resolveAnchoredDrawingPosition(anchor.projection, {
          ...frameBase,
          paragraphBox: box(top),
          anchorLineBox: { ...box(lineY), height: lineHeight },
          anchorCharacterX: x,
          columnBox: box(top),
          cellBox: null,
          layoutInCell: false,
        });
        const bottom =
          resolved.y +
          layoutBoxBottomBelowExtentTop(anchor.projection, measureInlineDrawing(anchor.projection));
        if (!resolved.layoutFallback && bottom > frameBase.contentHeight + BOTTOM_TOLERANCE)
          return true;
      }
      return false;
    };
  return {
    crosses: crossesWith(() => 0),
    moves: crossesWith((line, lastLine) =>
      spaceAfterBelowLift(paragraph, anchors, line, lastLine, scope.spaceAfter)
    ),
  };
}

/**
 * The paragraph's lines with each line's height raised to the room its own objects need below
 * its top, for `w:keepNext` pricing. A line fits with an object of height `h` when the object
 * ends above the margin where it is, or when `h` fits below the line's bottom (the object then
 * moves up, and starts at or below that bottom, and below the space after a page break line:
 * `spaceAfterBelowLift`). `opening` gives the space and top border above the first line, which
 * a paragraph-relative offset counts from. Modern modes only (`modern`); other modes return the
 * lines unchanged.
 */
export function linesWithOwnAnchorNeeds<T extends AnchorLine>(
  paragraph: OoxmlNode,
  lines: readonly T[],
  scope: OwnAnchorScope & {
    readonly modern: () => boolean;
    readonly opening: () => number;
    /** The space after that the paragraph applies. */
    readonly spaceAfter?: () => number;
  }
): readonly T[] {
  const anchors = ownPageFitAnchors(paragraph, scope);
  if (anchors.length === 0 || !scope.modern()) return lines;
  let fromParagraphTop = scope.opening();
  return lines.map((line, index) => {
    const lineTop = fromParagraphTop;
    fromParagraphTop += line.height;
    let need = line.height;
    const lastLine = index === lines.length - 1;
    const closing = scope.spaceAfter
      ? spaceAfterBelowLift(paragraph, anchors, line, lastLine, scope.spaceAfter)
      : 0;
    for (const anchor of anchors) {
      if (!onLine(anchor.start, line, lastLine)) continue;
      const vertical = anchor.projection.position!.vertical;
      const offset = vertical.align === null ? (vertical.offsetEmu ?? 0) / 12_700 : 0;
      // A first-line frame starts at the paragraph top, above the opening space and border.
      const belowLine = anchor.frame === 'line' && index > 0 ? offset : offset - lineTop;
      // A float lays out by its box: the turned box for a turned float, about the extent
      // centre. The offset places the extent top, and the box ends below it by
      // `layoutBoxBottomBelowExtentTop`, as the page fit above reads it.
      const extent = measureInlineDrawing(anchor.projection);
      const boxHeight = layoutBoxSize(anchor.projection, extent).height;
      // An aligned position aligns the box itself (`layoutBoxEdge`), so it ends one box
      // height below its top.
      const bottom =
        vertical.align === null
          ? layoutBoxBottomBelowExtentTop(anchor.projection, extent)
          : boxHeight;
      need = Math.max(need, Math.min(line.height + closing + boxHeight, belowLine + bottom));
    }
    return need === line.height ? line : { ...line, height: need };
  });
}
