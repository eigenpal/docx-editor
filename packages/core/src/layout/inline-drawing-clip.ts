// Rigid moves and region clips of a placed drawing's geometry. Split out of
// `drawing-layout.ts`, which re-exports the clips, so that module stays inside its line
// budget; behavior is unchanged.

import { clipBoxToRegion, hitBoundsOf } from './drawing-clip-box.ts';
import type { InlineDrawingRecord } from './drawing-layout.ts';
import { clipGeometryToRegion, type DrawingGeometry } from './drawing-geometry.ts';
import type { LayoutBox } from './semantic-records.ts';

/** Translate a drawing's geometry by (dx, dy); the same object when the move is negligible. */
export function shiftGeometry(geometry: DrawingGeometry, dx: number, dy: number): DrawingGeometry {
  if (Math.abs(dx) < 0.000_1 && Math.abs(dy) < 0.000_1) return geometry;
  const shiftBox = (box: LayoutBox): LayoutBox =>
    Object.freeze({ ...box, x: box.x + dx, y: box.y + dy });
  const shiftPoint = (point: { readonly x: number; readonly y: number }) =>
    Object.freeze({ x: point.x + dx, y: point.y + dy });
  return Object.freeze({
    ...geometry,
    contentBounds: shiftBox(geometry.contentBounds),
    paintBounds: shiftBox(geometry.paintBounds),
    hitBounds: shiftBox(geometry.hitBounds),
    transformedCorners: Object.freeze(geometry.transformedCorners.map(shiftPoint)),
    ...(geometry.imageTransformCorners
      ? { imageTransformCorners: Object.freeze(geometry.imageTransformCorners.map(shiftPoint)) }
      : {}),
    clipPolygon: geometry.clipPolygon ? Object.freeze(geometry.clipPolygon.map(shiftPoint)) : null,
  });
}

export function clipInlineDrawingRecordVertically(
  drawing: InlineDrawingRecord,
  regionTop: number,
  regionBottom: number
): InlineDrawingRecord {
  // A picture that paints in its turned box reaches past its extent on both sides.
  const across = drawing.geometry.turnedPaintBox ? drawing.paintBounds : drawing;
  return clipInlineDrawingRecordToRegion(
    drawing,
    Object.freeze({
      x: across.x,
      y: regionTop,
      width: across.width,
      height: Math.max(0, regionBottom - regionTop),
    })
  );
}

/** How far a picture must rise over its line to be cut: a line rounds to less than a twip. */
const LINE_RISE_EPSILON = 0.05;

/**
 * Clip a picture to its line. The top cut is at the line's top, or past the paragraph's own space
 * before its first line (`w:spacing`, CT_Spacing, ECMA-376 Part 1, 17.3.1.33): an exact line
 * height can be less than the picture's, which then rises over the line. A picture that paints
 * in its turned box (`turnedPicturePaintBox`) can also reach below its line. Its bottom cut is at
 * the line's bottom, or past the paragraph's own space after its last line. A top or bottom
 * border and its gap (`w:pBdr`, CT_PBdr, 17.3.1.24) count as that space. The space above a
 * `w:between` rule (17.3.1.5) belongs to the paragraph above the rule. Any other drawing keeps
 * its identity: a shape and a text box paint over the neighbouring lines.
 */
export function clipPictureToLine(
  drawing: InlineDrawingRecord,
  top: number,
  bottom: number
): InlineDrawingRecord {
  if (drawing.placeholderGraphicKind !== null || drawing.textArt) return drawing;
  const { y, height } = drawing.paintBounds;
  if (drawing.geometry.turnedPaintBox) {
    if (y >= top && y + height <= bottom) return drawing;
    return clipInlineDrawingRecordVertically(drawing, top, bottom);
  }
  if (y >= top - LINE_RISE_EPSILON) return drawing;
  return clipInlineDrawingRecordVertically(drawing, top, Math.max(top, y + height));
}

/** Clip paint/hit to `region` on both axes; authored `width`/`height` stay unchanged. */
export function clipInlineDrawingRecordToRegion(
  drawing: InlineDrawingRecord,
  region: LayoutBox
): InlineDrawingRecord {
  const paintBounds = clipBoxToRegion(drawing.paintBounds, region);
  const hitBounds = hitBoundsOf(paintBounds);
  const placed = placedContentOrigin(drawing);
  const dx = placed.x - drawing.geometry.contentBounds.x;
  const dy = placed.y - drawing.geometry.contentBounds.y;
  const shiftedGeometry = shiftGeometry(drawing.geometry, dx, dy);
  return Object.freeze({
    ...drawing,
    paintBounds,
    hitBounds,
    geometry: clipGeometryToRegion(shiftedGeometry, region),
  });
}

/**
 * Where the content box of a placed drawing starts: at the extent, or around the extent centre for
 * a picture that paints in its turned box (`turnedPicturePaintBox`).
 */
function placedContentOrigin(drawing: InlineDrawingRecord): {
  readonly x: number;
  readonly y: number;
} {
  if (!drawing.geometry.turnedPaintBox) return drawing;
  const { width, height } = drawing.geometry.contentBounds;
  return {
    x: drawing.x + (drawing.width - width) / 2,
    y: drawing.y + (drawing.height - height) / 2,
  };
}

/**
 * Clip an inline drawing to the paper sideways and the body band vertically. Text art whose ink
 * rises over its box (an arch) keeps that ink past the band, and a turned text box
 * (`a:xfrm/@rot`, CT_Transform2D, ECMA-376 Part 1, 20.1.7.6) keeps the corners that turn past
 * it, as a turned shape does. A negative top effect extent (`wp:effectExtent/@t`, CT_EffectExtent,
 * 20.4.2.6) takes room off the line, so an object on the first line can rise above the band. The
 * band cuts a picture there, but not a shape, a group, or a text box.
 */
export function clipInlineDrawingToBodyBand(
  drawing: InlineDrawingRecord,
  paper: LayoutBox,
  bandHeight: number
): InlineDrawingRecord {
  const past =
    drawing.textArt?.inkBounds !== undefined || !!drawing.textboxStory?.chromeRotationDegrees;
  const rises = drawing.placeholderGraphicKind !== null && drawing.geometry.effectInsets.top < 0;
  const y = past || rises ? -1e5 : 0;
  return clipInlineDrawingRecordToRegion(drawing, {
    x: paper.x,
    y,
    width: paper.width,
    height: past ? 2e5 : bandHeight - y,
  });
}

/**
 * Clip an inline drawing of a table cell, a header, a note, or a text box to `region`, the room
 * its paragraph has. A picture and a turned text box can reach above the paragraph. In a header
 * or a note they do so as in the body: a picture is cut at its line (`room`), and a text box is
 * not cut above. In a table cell and a text box both stay whole above here, because the cut at the
 * content area runs after vertical alignment (`story-content-clip.ts`). In a cell, so does every
 * drawing that the cut takes there (`cutInCell`).
 */
export function clipStoryLineDrawing(
  drawing: InlineDrawingRecord,
  region: LayoutBox,
  room: { readonly top: number; readonly bottom: number } | 'cell' | 'textbox'
): InlineDrawingRecord {
  const band = typeof room === 'string' ? null : room;
  const picture = drawing.placeholderGraphicKind === null && !drawing.textArt;
  const rises =
    picture ||
    !!drawing.textboxStory?.chromeRotationDegrees ||
    (room === 'cell' && drawing.cutInCell !== undefined);
  if (!rises) return clipInlineDrawingRecordToRegion(drawing, region);
  const top = picture && band ? Math.min(region.y, band.top) : -1e5;
  return clipInlineDrawingRecordToRegion(
    band ? clipPictureToLine(drawing, band.top, band.bottom) : drawing,
    { ...region, y: top, height: region.y + region.height - top }
  );
}
