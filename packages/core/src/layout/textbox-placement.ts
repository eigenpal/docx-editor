// Placement of a text box whose story sizes the box: an unwrapped story sets its width, and
// a story that fits its shape sets its height.

import type { DrawingProjection } from '../store/package/drawing-projection.ts';
import type { InlineDrawingLayoutInput } from './drawing-layout.ts';
import type { TextboxStoryLayouter } from './inline-textbox-flow.ts';
import type { TextboxStoryLayout } from './textbox-story-layout.ts';
import { hasTextboxWidthGrid, textboxWidthProjection } from './anchored-textbox-width.ts';
import { fitGroupTextboxes } from './group-textbox-fit.ts';

const EMU_PER_POINT = 12_700;

/**
 * The projection that places a text box whose unwrapped story sized its own width.
 *
 * Only the extent width changes, so frame alignment (center, right, inside, outside) resolves
 * against the box the text actually occupies. Returns the input unchanged otherwise.
 */
function textboxPlacementProjection(
  projection: DrawingProjection,
  story: TextboxStoryLayout | null | undefined
): DrawingProjection {
  if (story?.extentWidth === undefined && story?.extentHeight === undefined) return projection;
  const cx =
    story.extentWidth === undefined
      ? projection.extentEmu.cx
      : Math.round(story.extentWidth * EMU_PER_POINT);
  const cy =
    story.extentHeight === undefined
      ? projection.extentEmu.cy
      : Math.round(story.extentHeight * EMU_PER_POINT);
  if (cx === projection.extentEmu.cx && cy === projection.extentEmu.cy) return projection;
  return Object.freeze({
    ...projection,
    extentEmu: Object.freeze({ cx, cy }),
  });
}

/**
 * Placed projections per layouter. Break synthesizes a paragraph's zones once per line, and
 * one layouter serves one layout pass, so each box that sizes itself lays out once per pass.
 */
const placedByLayouter = new WeakMap<
  TextboxStoryLayouter,
  WeakMap<DrawingProjection, DrawingProjection>
>();

/**
 * Whether the drawing is a group with a text box member that fits its text, so layout sizes
 * the group by its members ({@link fitGroupTextboxes}). The projection records the bottom of
 * the members that keep their box only for such a group.
 */
export function groupFitsToText(projection: DrawingProjection): boolean {
  return projection.groupFixedMembersBottomEmu !== undefined;
}

/** Whether the drawing's size comes from its text: a text box or a group member that fits. */
function sizedByText(projection: DrawingProjection): boolean {
  const story = projection.textboxStory;
  return story?.noWrap === true || story?.fitHeightToText === true || groupFitsToText(projection);
}

/** Laid-out stories per layouter, so placement and the record share one layout per pass. */
const storiesByLayouter = new WeakMap<
  TextboxStoryLayouter,
  WeakMap<DrawingProjection, TextboxStoryLayout | null>
>();

/** The drawing's own text box story as `layoutTextboxStory` lays it out, once per pass. */
export function textboxStoryOf(
  projection: DrawingProjection,
  layoutTextboxStory: TextboxStoryLayouter | undefined
): TextboxStoryLayout | null | undefined {
  if (!projection.textboxStory || !layoutTextboxStory) return undefined;
  let stories = storiesByLayouter.get(layoutTextboxStory);
  if (!stories) {
    stories = new WeakMap();
    storiesByLayouter.set(layoutTextboxStory, stories);
  }
  let story = stories.get(projection);
  if (story === undefined) {
    story = layoutTextboxStory(projection);
    stories.set(projection, story);
  }
  return story;
}

/**
 * The projection with its anchored width and any content-based size applied. Placement, paint,
 * wrap zones, line heights and table cells all read this size. The input itself for any other
 * drawing, or without a layouter.
 */
export function textSizedProjection(
  projection: DrawingProjection,
  layoutTextboxStory: TextboxStoryLayouter | undefined
): DrawingProjection {
  if (!layoutTextboxStory) return projection;
  const fit = sizedByText(projection);
  if (!fit && !hasTextboxWidthGrid(projection)) return projection;
  let placed = placedByLayouter.get(layoutTextboxStory);
  if (!placed) {
    placed = new WeakMap();
    placedByLayouter.set(layoutTextboxStory, placed);
  }
  let result = placed.get(projection);
  if (!result) {
    result = textboxWidthProjection(projection);
    if (fit) {
      const story = textboxStoryOf(projection, layoutTextboxStory);
      result = fitGroupTextboxes(textboxPlacementProjection(result, story), layoutTextboxStory);
    }
    placed.set(projection, result);
  }
  return result;
}

/**
 * `pieces` with each inline DrawingML text box that fits its text, and each inline group whose
 * text box members fit theirs, sized to that text, so its line reserves the fitted box. The
 * same array when no piece holds such a drawing.
 */
export function withFittedInlineTextboxes<
  P extends { readonly inlineDrawing?: InlineDrawingLayoutInput },
>(pieces: P[], layoutTextboxStory: TextboxStoryLayouter | undefined): P[] {
  const fits = (piece: P) => {
    const projection = piece.inlineDrawing?.projection;
    return (
      projection !== undefined &&
      (projection.textboxStory?.drawingFit === true || groupFitsToText(projection))
    );
  };
  if (!layoutTextboxStory || !pieces.some(fits)) return pieces;
  return pieces.map((piece) => {
    const drawing = piece.inlineDrawing;
    if (!drawing || !fits(piece)) return piece;
    const projection = textSizedProjection(drawing.projection, layoutTextboxStory);
    return projection === drawing.projection
      ? piece
      : { ...piece, inlineDrawing: Object.freeze({ ...drawing, projection }) };
  });
}
