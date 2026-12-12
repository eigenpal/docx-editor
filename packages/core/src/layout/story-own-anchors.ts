// A header or footer paragraph and the wrapping objects that it anchors.
//
// ECMA-376 Part 1 §17.10.4 hdr and §17.10.3 ftr (CT_HdrFtr) hold block-level content, like
// the body. §20.4.2.3 anchor (CT_Anchor) gives a floating object one position, from
// §20.4.2.11 positionV (CT_PosV) and §20.4.2.12 posOffset, and text wraps around the object
// at that position (§20.4.2.17 wrapSquare, §20.4.2.19 wrapTight, §20.4.2.18 wrapThrough).
// So a header or footer paragraph with no room beside its own object starts at the bottom
// edge of the object plus `distB`. An empty paragraph moves too, and the story grows with it.
// A line that a tight or through object blocks moves down in steps of its own height instead,
// to the first step that is clear of the object.
//
// The spacing before the paragraph (§17.3.1.33 spacing, CT_Spacing) and its top border
// (§17.3.1.24 pBdr, CT_PBdr) belong to the first line: the object blocks that line when it
// reaches into them, and the line then takes them again below the object. Later lines meet
// the object where it is. Known limit: below a tight or through object the steps of the first
// line do not include that space.
//
// Header and footer paragraphs use cell flow, which carves the objects of a paragraph at the
// paragraph top, whatever their offset, and never moves an empty paragraph below its own
// object. This module gives the break the true top of an object for the positioning bases
// (§20.4.3.5 ST_RelFromV) that are known while the paragraph breaks:
// - `paragraph`, in a header and in a footer;
// - `topMargin`, in a header whose distance from the sheet top is known;
// - `page`, in such a header, for an object that starts at or above the first line.
// The other paragraphs of the story read the record of a `page` object in page-content
// coordinates, so they do not wrap around the object where it is. An anchor paragraph that
// stays above its `page` object would let them run across it. Such a paragraph keeps the
// cell-flow position, which adds the height of the object to the paragraph.
// A paragraph with an own side-wrapping object on any other base keeps the cell-flow position
// for all its objects, and its empty paragraph keeps its place:
// - a `line` base follows the line that the object can move;
// - a `margin` base follows the height of the story;
// - a footer moves with its own height, so the sheet does not position its objects before
//   the footer is laid out.
// Table cells, text boxes, and notes keep the cell-flow rule. So does a story whose text does
// not wrap around its objects (before compatibility mode 15, §17.15.3.4 compatSetting).
//
// Known limits, which this module does not change:
// - The break of a later paragraph tests its first line above its own spacing before. So that
//   line can reach into an object of a paragraph above it, by that spacing at most.
// - The story flow repeats until the published objects stop moving. A story where an object
//   moves lines of a paragraph above its anchor can alternate and keep its last flow.

import type { OoxmlNode } from '../store/package/ooxml-tree.ts';
import type { DrawingProjection } from '../store/package/drawing-projection.ts';
import type { BodyAnchorFrameBase } from './body-flow-helpers.ts';
import type { CellAnchorScope } from './cell-anchor-layout.ts';
import {
  anchoredDrawingAtomsInParagraph,
  drawingModelOffsetsInParagraph,
} from './drawing-atom-walk.ts';
import {
  resolveAnchoredDrawingPosition,
  type InlineDrawingLayoutContext,
} from './drawing-layout.ts';
import type { WrapExclusionInput } from './drawing-wrap.ts';
import type { LayoutBox } from './semantic-records.ts';

/** Whether the wrap leaves text beside the object: square, tight, or through. */
function wrapsBeside(projection: DrawingProjection): boolean {
  return (
    projection.wrap === 'square' || projection.wrap === 'tight' || projection.wrap === 'through'
  );
}

/**
 * How far below its page-content position a header object sits in story coordinates, when the
 * page or the top margin positions it. Null for every other story and base. A `page` position
 * resolves from the authored top margin (`contentInsetTop`), and the sheet top is at
 * `topMarginFrameOrigin` in story coordinates. A `topMargin` position already resolves from
 * the sheet top in story coordinates.
 */
function headerSheetShift(frame: BodyAnchorFrameBase, relativeFrom: string): number | null {
  if (frame.storyKind !== 'header' || frame.topMarginFrameOrigin === undefined) return null;
  if (relativeFrom === 'topMargin') return 0;
  return relativeFrom === 'page' ? frame.contentInsetTop + frame.topMarginFrameOrigin : null;
}

/** A header or footer paragraph outside a table cell whose text wraps around its objects. */
export interface StoryOwnAnchor {
  /** The frames of the story, which place the paragraph's own wrapping objects. */
  readonly frame: BodyAnchorFrameBase;
  /**
   * The spacing before and the top border extent that placement adds above the first line.
   * The break does not count them, so its lines are this far above their place.
   */
  readonly spaceAbove: number;
}

/** The same, for the line that the break builds. */
export type StoryOwnLineAnchor = StoryOwnAnchor & { readonly firstLine: boolean };

/** What a cell-flow paragraph's break reads about the story that holds it. */
export interface StoryParagraphAnchorFlow {
  readonly flow: {
    /** A header paragraph's frames, which place its top-and-bottom bands. */
    readonly anchorFrameBase?: BodyAnchorFrameBase;
    readonly storyOwnAnchor?: StoryOwnAnchor;
  };
  /**
   * What the paragraph's own objects add to the cache identity of its break. A non-empty token
   * makes the caller key the break by the paragraph start. An object that the sheet positions
   * is carved at a place that depends on that start. An object that its paragraph positions
   * moves with the paragraph, so it adds only the space above the first line, when there is
   * some: that space depends on the paragraph before.
   */
  readonly token: string;
}

const NO_STORY: StoryParagraphAnchorFlow = Object.freeze({ flow: Object.freeze({}), token: '' });

/**
 * The story inputs of the break of `paragraph`. `spaceAbove` is the spacing before and the top
 * border extent that placement adds above the first line.
 */
export function storyParagraphAnchorFlow(
  deps: {
    readonly anchorFrameBase?: (() => BodyAnchorFrameBase) | undefined;
    readonly inlineDrawingLayout?: InlineDrawingLayoutContext | undefined;
  },
  scope: CellAnchorScope,
  paragraph: OoxmlNode,
  spaceAbove: number
): StoryParagraphAnchorFlow {
  const frame = scope.inTableCell ? undefined : deps.anchorFrameBase?.();
  if (!frame) return NO_STORY;
  const header = frame.storyKind === 'header';
  if (!scope.anchorsWrapText || (!header && frame.storyKind !== 'footer'))
    return header ? { flow: { anchorFrameBase: frame }, token: '' } : NO_STORY;
  let sheetFramed = false;
  let carved = false;
  if (deps.inlineDrawingLayout && drawingModelOffsetsInParagraph(paragraph).size > 0)
    for (const { projection } of anchoredDrawingAtomsInParagraph(
      paragraph,
      deps.inlineDrawingLayout
    )) {
      if (!wrapsBeside(projection) || projection.anchor?.simplePos) continue;
      const from = projection.position?.vertical.relativeFrom ?? '';
      const sheet = headerSheetShift(frame, from) !== null;
      sheetFramed ||= sheet;
      carved ||= sheet || from === 'paragraph';
    }
  return {
    flow: {
      ...(header ? { anchorFrameBase: frame } : {}),
      storyOwnAnchor: { frame, spaceAbove },
    },
    token:
      (sheetFramed ? '|own-sheet-framed' : '') +
      (carved && spaceAbove !== 0 ? `|own-space-above:${spaceAbove}` : ''),
  };
}

/** What the break of a paragraph gives to carve the paragraph's own objects. */
export interface StoryOwnCarveOptions {
  readonly storyOwn?: StoryOwnLineAnchor | undefined;
  readonly contentLeft: number;
  readonly contentRight: number;
  readonly paragraphStartY: number;
}

/**
 * Whether the break carves the own side-wrapping objects of a header or footer paragraph where
 * they are. `projections` are those objects. The rule is for the whole paragraph: when one
 * object keeps the cell-flow position (see the module comment), all of them keep it. Else an
 * object at its place and an object at the paragraph top would leave a line between them that
 * crosses one of the objects.
 */
export function storyOwnAnchorsCarved(
  projections: readonly DrawingProjection[],
  options: StoryOwnCarveOptions
): boolean {
  return (
    options.storyOwn !== undefined &&
    projections.every((projection) => storyOwnAnchorTop(projection, options) !== null)
  );
}

/**
 * Top of a wrapping object that a header or footer paragraph anchors, in the coordinates of the
 * paragraph's break, or null when the break keeps the cell-flow position (see the module
 * comment). The lines of the break are `spaceAbove` above their place, so the object is too.
 *
 * `paragraphStartY` is the top of the paragraph box, above the spacing before: a `paragraph`
 * base measures from there (§20.4.3.5 ST_RelFromV, §20.4.2.12 posOffset).
 */
export function storyOwnAnchorTop(
  projection: DrawingProjection,
  options: StoryOwnCarveOptions
): number | null {
  const paragraphTop = options.paragraphStartY;
  const frame = options.storyOwn?.frame;
  const vertical = projection.position?.vertical;
  if (!frame || !vertical || projection.anchor?.simplePos) return null;
  const shift =
    vertical.relativeFrom === 'paragraph' ? 0 : headerSheetShift(frame, vertical.relativeFrom);
  if (shift === null) return null;
  const box: LayoutBox = Object.freeze({
    x: options.contentLeft,
    y: paragraphTop,
    width: Math.max(1, options.contentRight - options.contentLeft),
    height: 0,
  });
  const resolved = resolveAnchoredDrawingPosition(projection, {
    ...frame,
    paragraphBox: box,
    anchorLineBox: box,
    anchorCharacterX: options.contentLeft,
    columnBox: box,
    cellBox: null,
    layoutInCell: false,
  });
  if (resolved.layoutFallback) return null;
  const top = resolved.y + shift - options.storyOwn!.spaceAbove;
  // A `page` object that starts below the first line keeps the cell-flow position.
  return vertical.relativeFrom === 'page' && top > paragraphTop + 0.001 ? null : top;
}

/**
 * The band of a zone that the break carves, for the line being built. `own` is set for an
 * object that {@link storyOwnAnchorTop} placed. Its band for the first line also covers the
 * space above that line, below the object: the object blocks the first line when it reaches
 * into that space, and a blocked first line takes the space again below the object.
 */
export function storyOwnBand(
  input: WrapExclusionInput,
  verticalBand: LayoutBox,
  own: StoryOwnLineAnchor | false | undefined
): {
  readonly input: WrapExclusionInput;
  readonly verticalBand: LayoutBox;
  readonly storyPlaced?: true;
} {
  if (!own) return { input, verticalBand };
  const below = own.firstLine ? Math.max(0, own.spaceAbove) : 0;
  if (!(below > 0)) return { input, verticalBand, storyPlaced: true };
  return {
    input: {
      ...input,
      wrapDistances: { ...input.wrapDistances, bottom: input.wrapDistances.bottom + below },
      ...(input.contourFoot !== undefined ? { contourFoot: input.contourFoot + below } : {}),
    },
    verticalBand: { ...verticalBand, height: verticalBand.height + below },
    storyPlaced: true,
  };
}
