// The wrap input of a floating object: the box or polygon that keeps text off it, from its
// projection and laid-out geometry (`wp:wrapSquare`, CT_WrapSquare, `wp:wrapTight`,
// CT_WrapTight, `wp:wrapThrough`, CT_WrapThrough, and `wp:wrapTopAndBottom`, CT_WrapTopBottom,
// ECMA-376 Part 1, 20.4.2.17 to 20.4.2.20).

import type { DrawingProjection, ImageWrapTarget } from '../store/package/drawing-projection.ts';
import type { DrawingGeometry } from './drawing-geometry.ts';
import { type WrapExclusionInput, wrapExclusionFromProjection } from './drawing-wrap.ts';
import type { LayoutBox } from './semantic-records.ts';
import { turnedWrapBox } from './textbox-wrap-box.ts';
import { floatExtentSize, turnedLayoutBox } from './turned-float-layout.ts';

export function wrapProducesExclusion(wrap: ImageWrapTarget): boolean {
  return wrap !== 'inline' && wrap !== 'behind' && wrap !== 'inFront';
}

function exclusionModeFromWrap(wrap: ImageWrapTarget): WrapExclusionInput['mode'] | null {
  switch (wrap) {
    case 'inline':
    case 'behind':
    case 'inFront':
      return null;
    case 'square':
    case 'squareLeft':
    case 'squareRight':
      return 'square';
    case 'tight':
      return 'tight';
    case 'through':
      return 'through';
    case 'topAndBottom':
      return 'topAndBottom';
    default:
      return null;
  }
}

export function wrapExclusionInputForProjection(options: {
  readonly projection: DrawingProjection;
  readonly geometry: DrawingGeometry;
  readonly contentLeft: number;
  readonly contentRight: number;
  readonly anchorX: number;
  readonly anchorY: number;
}): WrapExclusionInput | null {
  const mode = exclusionModeFromWrap(options.projection.wrap);
  if (!mode || !options.projection.wrapGeometry) return null;
  const wrap = options.projection.wrapGeometry;
  const extent = floatExtentSize(options.projection, options.geometry.contentBounds);
  const box = { x: options.anchorX, y: options.anchorY, ...extent };
  // A turned DrawingML float keeps text off the box it lays out by, its turned box or its
  // extent, with the wrap distances as written (`turned-float-layout.ts`). A turned legacy text
  // box keeps text off both its box and the box turned about its centre.
  const turnLayout = options.projection.turnLayout;
  const turn = options.projection.textboxStory?.legacyFrame?.rotationDegrees ?? 0;
  const contentBounds = Object.freeze(
    turnLayout === 'turned'
      ? turnedLayoutBox(box)
      : turnLayout === 'extent' || !turn
        ? box
        : turnedWrapBox(box, turn, wrap.distancesEmu)
  );
  const layoutTurn = options.projection.layoutTurn;
  const input = wrapExclusionFromProjection({
    mode,
    contentBounds,
    geometry: options.geometry,
    wrapDistancesEmu: wrap.distancesEmu,
    polygonEmu: wrap.polygon,
    // A turned float's polygon is drawn on its unturned extent and turns with it. Only a
    // picture's geometry turns too, so only a picture's clip still bounds the box that stands in
    // for a missing polygon.
    ...(layoutTurn
      ? { polygonFrame: { box, turn: layoutTurn, keepsClip: Boolean(options.projection.picture) } }
      : {}),
    // `wp:docPr` (CT_NonVisualDrawingProps, 20.4.2.5) is required, so only a legacy VML float, with
    // a `wrapcoords` contour instead of a `wp:wrapPolygon`, has no id.
    outlineCutsPolygon: options.projection.docPrId === null,
    crop: options.projection.picture?.crop ?? { left: 0, top: 0, right: 0, bottom: 0 },
    transform: (!layoutTurn && options.projection.picture?.transform) || IDENTITY_TRANSFORM,
    extentWidthPt: box.width,
    extentHeightPt: box.height,
    // The wrap element's own `wrapText`: the menu target has no `largest`, which keeps text on
    // the wider side of the float only.
    textSide: wrap.textSide,
    contentLeft: options.contentLeft,
    contentRight: options.contentRight,
  });
  // The effect extent can take a turned float's whole box back: it then keeps no text off.
  return turnLayout === 'turned' && effectEmptiesBox(contentBounds, options.geometry.effectInsets)
    ? null
    : input;
}

const IDENTITY_TRANSFORM = Object.freeze({
  rotationDegrees: 0,
  flipHorizontal: false,
  flipVertical: false,
  offsetEmu: Object.freeze({ x: 0, y: 0 }),
  extentEmu: Object.freeze({ cx: 0, cy: 0 }),
});

function effectEmptiesBox(box: LayoutBox, effect: DrawingGeometry['effectInsets']): boolean {
  return (
    box.width + effect.left + effect.right <= 0 || box.height + effect.top + effect.bottom <= 0
  );
}
