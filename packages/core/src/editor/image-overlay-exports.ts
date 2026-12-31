// What an image overlay needs from the engine, re-exported by `index.ts`.
export {
  computeImageResizeResult,
  createImageOverlayScrollPort,
  cssPixelsToLayoutPoints,
  layoutPointsToCssPixels,
  overlayFrameCssBox,
  overlayFrameToSheetCssPixels,
  overlayHostOrigin,
  resizePreservesAspect,
  surfacePaintScale,
  finalizeImageOverlayInteraction,
  nudgedImagePosition,
  shownImagePosition,
  type AnchorFrameOrigin,
  type ImageResizeResult,
  type FinalizedImageOverlayInteraction,
  type OverlayFrameRect,
  type SurfaceOverlayCoordinates,
} from './surface-overlay-coordinates.ts';
export type { OverlayFrameTurn } from './shape-drawings.ts';
