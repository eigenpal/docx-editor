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

/**
 * Clip a picture that paints in its turned box (`turnedPicturePaintBox`) to its line. The line
 * keeps room for less than that box, so the box can reach over the lines above and below. The cut
 * is at the line's edges, or past the paragraph's own space before its first line and after its
 * last one (`w:spacing`, CT_Spacing, ECMA-376 Part 1, 17.3.1.33). A top or bottom border and its
 * gap (`w:pBdr`, CT_PBdr, 17.3.1.24) count as that space. Any other drawing keeps its identity: a
 * shape and a text box paint over the neighbouring lines.
 */
export function clipTurnedPictureToLine(
  drawing: InlineDrawingRecord,
  top: number,
  bottom: number
): InlineDrawingRecord {
  const bounds = drawing.paintBounds;
  if (!drawing.geometry.turnedPaintBox) return drawing;
  if (bounds.y >= top && bounds.y + bounds.height <= bottom) return drawing;
  return clipInlineDrawingRecordVertically(drawing, top, bottom);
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
 * its paragraph has. A turned one can reach above the paragraph. In a header or a note it does so
 * as in the body: a picture is cut at its line (`band`), and a text box is not cut above. A table
 * cell and a text box cut a picture at the top of their content (`band.contentTop`) instead of at
 * its line. A table cell (`band.cell`) also cuts a text box there, unless that text box keeps the
 * room of its extent.
 */
export function clipStoryLineDrawing(
  drawing: InlineDrawingRecord,
  region: LayoutBox,
  band: {
    readonly top: number;
    readonly bottom: number;
    readonly contentTop?: number;
    readonly cell?: boolean;
  }
): InlineDrawingRecord {
  const { contentTop } = band;
  const picture = drawing.geometry.turnedPaintBox;
  const box =
    drawing.textboxStory?.chromeRotationDegrees && (!band.cell || drawing.keepsExtentRoom);
  if (!picture && !box) return clipInlineDrawingRecordToRegion(drawing, region);
  const top = box ? -1e5 : Math.min(region.y, contentTop ?? band.top);
  return clipInlineDrawingRecordToRegion(
    contentTop === undefined ? clipTurnedPictureToLine(drawing, band.top, band.bottom) : drawing,
    { ...region, y: top, height: region.y + region.height - top }
  );
}
