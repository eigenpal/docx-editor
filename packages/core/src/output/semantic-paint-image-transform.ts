// The CSS a ready picture paints with inside its frame: the transform stage's matrix and the
// crop (`a:srcRect`, CT_RelativeRect, ECMA-376 Part 1, 20.1.8.55) of the image in its viewport.
// Values are validated numbers only (see `semantic-paint-drawings.ts` for the trust boundary).

import { cssTransformForDrawingImage } from '../layout/drawing-geometry.ts';
import { pictureCornerFrame } from '../layout/drawing-group-picture-layers.ts';
import type { AnchoredDrawingRecord, InlineDrawingRecord } from '../layout/drawing-layout.ts';

function finiteStyle(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return String(value);
}

/**
 * Pixel transform — xfrm affine into wp:extent; crop stays inside the transform stage. The stage
 * is `scale` CSS pixels per point, which the matrix translation must use.
 */
export function imagePaintTransformStyle(
  drawing: InlineDrawingRecord | AnchoredDrawingRecord,
  scale: number
): string | undefined {
  // A group picture turns and mirrors about the centre of its own frame.
  const turned = drawing.groupPicture
    ? pictureCornerFrame(drawing.geometry.imageTransformCorners ?? [])
    : null;
  if (drawing.groupPicture) {
    if (!turned || (turned.rotationDegrees === 0 && !turned.flipH)) return undefined;
    return `rotate(${finiteStyle(turned.rotationDegrees)}deg)${turned.flipH ? ' scaleX(-1)' : ''}`;
  }
  const content = drawing.geometry.contentBounds;
  return cssTransformForDrawingImage({
    transform: drawing.transform,
    contentWidth: content.width,
    contentHeight: content.height,
    scale,
  });
}

export function cropImageStyles(
  drawing: InlineDrawingRecord | AnchoredDrawingRecord,
  resource: Extract<InlineDrawingRecord['resource'], { kind: 'ready' }>
): {
  readonly width: string;
  readonly height: string;
  readonly left: string;
  readonly top: string;
} {
  const { crop } = drawing;
  const left = Math.max(0, Math.min(1, crop.left));
  const top = Math.max(0, Math.min(1, crop.top));
  const right = Math.max(0, Math.min(1, crop.right));
  const bottom = Math.max(0, Math.min(1, crop.bottom));
  const visibleW = Math.max(0.000_1, 1 - left - right);
  const visibleH = Math.max(0.000_1, 1 - top - bottom);
  void resource;
  return Object.freeze({
    width: `${finiteStyle((1 / visibleW) * 100)}%`,
    height: `${finiteStyle((1 / visibleH) * 100)}%`,
    left: `${finiteStyle((-left / visibleW) * 100)}%`,
    top: `${finiteStyle((-top / visibleH) * 100)}%`,
  });
}
