// Shared overlay coordinate mapping — same transform the painter and selection overlay use.
//
// Layout records are in points; paint multiplies by `zoom * 96/72`. Image overlay chrome must
// use this scale in both directions so pointer deltas invert exactly.

import type {
  DrawingPositionInput,
  DrawingTransform,
} from '../store/package/drawing-projection.ts';
import type { SemanticLayout } from '../layout/semantic-records.ts';
import type { OverlayFrameTurn } from './shape-drawings.ts';
import type {
  ImageInteractionSession,
  ImageResizeHandle,
  SelectedDrawingOverlayTarget,
} from './docx-editor-images.ts';
import { EMU_PER_POINT, pointsToEmu, computeMovedImagePosition } from './docx-editor-images.ts';

/** Points → CSS pixels at the given zoom (matches `mountPaginatedSurface` / semantic paint). */
export function surfacePaintScale(zoom: number): number {
  return zoom * (96 / 72);
}

/** Layout points to CSS pixels. Pair with {@link surfacePaintScale} for the current zoom. */
export function layoutPointsToCssPixels(points: number, paintScale: number): number {
  return points * paintScale;
}

/** CSS pixels back to layout points — what a pointer event's coordinates must go through. */
export function cssPixelsToLayoutPoints(pixels: number, paintScale: number): number {
  return pixels / paintScale;
}

/**
 * What an overlay needs to place itself over the painted pages: the zoom scale, and where each
 * page sits horizontally.
 *
 * Per-page X offsets rather than one origin, because pages are centred independently and a
 * narrower page in a mixed-size document does not start where its neighbours do.
 */
export interface SurfaceOverlayCoordinates {
  readonly paintScale: number;
  readonly pageOffsetX: ReadonlyMap<number, number>;
}

/** A rectangle in one page's content frame, in layout points. */
export interface OverlayFrameRect {
  readonly pageIndex: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Page-content frame → sheet-space CSS pixels (matches `paintSelectionOverlay`). */
export function overlayFrameToSheetCssPixels(
  layout: SemanticLayout,
  frame: OverlayFrameRect,
  coordinates: SurfaceOverlayCoordinates
): {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
} {
  const page =
    layout.pages.find((entry) => entry.index === frame.pageIndex) ?? layout.pages[frame.pageIndex];
  if (!page) return { left: 0, top: 0, width: 0, height: 0 };
  const offsetX = coordinates.pageOffsetX.get(page.index) ?? 0;
  const scale = coordinates.paintScale;
  return Object.freeze({
    left: (page.contentBox.x + frame.x + offsetX) * scale,
    top: (page.contentBox.y + frame.y) * scale,
    width: frame.width * scale,
    height: frame.height * scale,
  });
}

/**
 * The CSS box of a drawing's selection frame, from `rect`, the frame placed in CSS pixels by
 * {@link overlayFrameToSheetCssPixels}. A turned shape's frame is its unturned extent, centred
 * on `rect` (the box the turned extent covers) and turned about its centre, so it hugs the
 * shape at any angle. An upright drawing keeps `rect`.
 *
 * @public
 */
export function overlayFrameCssBox(
  rect: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  },
  turn: OverlayFrameTurn | undefined,
  paintScale: number
): {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly transform?: string;
} {
  if (!turn || !Number.isFinite(turn.rotationDegrees)) return rect;
  const width = turn.width * paintScale;
  const height = turn.height * paintScale;
  return Object.freeze({
    left: rect.left + (rect.width - width) / 2,
    top: rect.top + (rect.height - height) / 2,
    width,
    height,
    transform: `rotate(${turn.rotationDegrees}deg)`,
  });
}

/**
 * Where the painted surface's box begins inside overlay chrome's containing block, in CSS pixels.
 *
 * {@link overlayFrameToSheetCssPixels} produces coordinates relative to the surface element —
 * the box the pages paint into — but overlay chrome portals OUTSIDE that element, and its
 * absolutely positioned pieces resolve against the nearest positioned ancestor. The surface
 * centres itself inside that ancestor with a stylesheet margin, so a frame placed without this
 * origin lands at the far left of the viewport, one full centring margin off the image it rings.
 * `offsetLeft`/`offsetTop` measure against the same positioned ancestor the chrome resolves
 * against — every element between the two is static — which is what makes the two spaces agree.
 */
export function overlayHostOrigin(surfaceElement: HTMLElement | null): {
  readonly left: number;
  readonly top: number;
} {
  if (!surfaceElement) return Object.freeze({ left: 0, top: 0 });
  return Object.freeze({ left: surfaceElement.offsetLeft, top: surfaceElement.offsetTop });
}

/**
 * Whether this handle drag should preserve aspect ratio. A corner of a picture keeps it unless
 * Shift is held; a corner of a text box or a shape (`textbox`) resizes freely unless Shift is
 * held. A side handle never keeps it, and `aspectLocked` always does.
 */
export function resizePreservesAspect(
  handle: ImageResizeHandle,
  aspectLocked: boolean,
  shiftKey: boolean,
  textbox = false
): boolean {
  if (aspectLocked) return true;
  if (handle.length === 1) return false;
  return textbox ? shiftKey : !shiftKey;
}

const HANDLE_ORDER: readonly ImageResizeHandle[] = ['e', 'se', 's', 'sw', 'w', 'nw', 'n', 'ne'];

/**
 * Where an anchored drawing's positioning frame begins, in layout points.
 *
 * An anchored drawing's offsets are relative to a base the file names (page, margin, column, …),
 * so a move drag needs that base's origin to turn a pointer delta into a stored offset.
 */
export interface AnchorFrameOrigin {
  readonly x: number;
  readonly y: number;
}

/** Map a screen-space handle on the AABB to the local extent axes after rotation and flips. */
function localHandle(handle: ImageResizeHandle, transform: DrawingTransform): ImageResizeHandle {
  let index = HANDLE_ORDER.indexOf(handle);
  if (transform.flipHorizontal) index = (4 - index + 8) % 8;
  if (transform.flipVertical) index = (8 - index) % 8;
  const steps = Math.round(transform.rotationDegrees / 45) % 8;
  return HANDLE_ORDER[(index - steps + 8) % 8]!;
}

function inverseTransformDelta(
  deltaX: number,
  deltaY: number,
  transform: DrawingTransform
): { readonly x: number; readonly y: number } {
  let x = deltaX;
  let y = deltaY;
  const radians = (-transform.rotationDegrees * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const rotatedX = x * cos - y * sin;
  const rotatedY = x * sin + y * cos;
  x = rotatedX;
  y = rotatedY;
  if (transform.flipHorizontal) x = -x;
  if (transform.flipVertical) y = -y;
  return Object.freeze({ x, y });
}

function emuToPoints(emu: number): number {
  return emu / EMU_PER_POINT;
}

/**
 * One resize frame: the extent to store, and the box to draw while the pointer is still down.
 *
 * Both, because they are different spaces — the extent is EMU for the file, the preview is
 * points for the overlay — and computing them separately would let the handle drift from the
 * rectangle it is dragging.
 */
export interface ImageResizeResult {
  readonly widthEmu: number;
  readonly heightEmu: number;
  readonly previewBounds: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly position: DrawingPositionInput | null;
}

/**
 * Resolve one resize frame from the pointer's current position.
 *
 * Handles rotation and flips by mapping the SCREEN-space handle back to the drawing's local axes
 * first: dragging the visually-right handle of a 90°-rotated image must change its stored height,
 * and a flipped image's handles move in the opposite direction from where they appear.
 */
export function computeImageResizeResult(options: {
  readonly handle: ImageResizeHandle;
  readonly startWidthEmu: number;
  readonly startHeightEmu: number;
  readonly startBounds: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly startPosition: DrawingPositionInput | null;
  readonly anchorFrameOrigin?: AnchorFrameOrigin | null;
  readonly deltaXPt: number;
  readonly deltaYPt: number;
  readonly transform: DrawingTransform;
  readonly preserveAspect: boolean;
  readonly kind: 'inline' | 'anchored';
  /** The overlay target's `turnedFrame`: the frame is a floating picture's turned box. */
  readonly turnedFrame?: boolean;
}): ImageResizeResult {
  const local = inverseTransformDelta(options.deltaXPt, options.deltaYPt, options.transform);
  let widthPt = emuToPoints(options.startWidthEmu);
  let heightPt = emuToPoints(options.startHeightEmu);
  const aspect = widthPt / heightPt;
  const handle = localHandle(options.handle, options.transform);

  const horizontal = handle.includes('e') ? local.x : handle.includes('w') ? -local.x : 0;
  const vertical = handle.includes('s') ? local.y : handle.includes('n') ? -local.y : 0;

  // A flat axis is a straight line's (`ST_PositiveCoordinate` 0): it stays 0, so the line keeps
  // its direction, and no aspect applies.
  const flatWidth = options.startWidthEmu === 0;
  const flatHeight = options.startHeightEmu === 0;
  widthPt = flatWidth ? 0 : Math.max(1, widthPt + horizontal);
  heightPt = flatHeight ? 0 : Math.max(1, heightPt + vertical);

  if (options.preserveAspect && !flatWidth && !flatHeight) {
    const corner = handle.length === 2;
    if (corner) {
      const scaleFactor = Math.max(
        widthPt / emuToPoints(options.startWidthEmu),
        heightPt / emuToPoints(options.startHeightEmu)
      );
      widthPt = Math.max(1, emuToPoints(options.startWidthEmu) * scaleFactor);
      heightPt = Math.max(1, widthPt / aspect);
    } else if (handle === 'e' || handle === 'w') {
      heightPt = Math.max(1, widthPt / aspect);
    } else {
      widthPt = Math.max(1, heightPt * aspect);
    }
  }

  const startWidthPt = emuToPoints(options.startWidthEmu);
  const startHeightPt = emuToPoints(options.startHeightEmu);
  const widthScale = flatWidth ? 1 : widthPt / startWidthPt;
  const heightScale = flatHeight ? 1 : heightPt / startHeightPt;

  // A quarter-turned inline picture shows its turned box, and so does a floating one that
  // layout marked (`turnedFrame`, `layout/turned-float-layout.ts`): a screen axis of the frame
  // is the other extent axis. An unmarked floating picture shows its extent box.
  const turnedFrame = options.kind === 'anchored' && options.turnedFrame === true;
  const axesSwapped =
    Math.abs(options.transform.rotationDegrees % 180) === 90 &&
    (options.kind === 'inline' || turnedFrame);
  // A flat axis keeps its painted size and place: the line neither grows nor moves across it.
  const flatScreenX = axesSwapped ? flatHeight : flatWidth;
  const flatScreenY = axesSwapped ? flatWidth : flatHeight;
  const previewWidth = flatScreenX
    ? options.startBounds.width
    : Math.max(
        1,
        axesSwapped
          ? options.startBounds.width + heightPt - startHeightPt
          : options.startBounds.width * widthScale
      );
  const previewHeight = flatScreenY
    ? options.startBounds.height
    : Math.max(
        1,
        axesSwapped
          ? options.startBounds.height + widthPt - startWidthPt
          : options.startBounds.height * heightScale
      );
  let previewX = options.startBounds.x;
  let previewY = options.startBounds.y;
  const screenHandle = options.handle;
  if (screenHandle.includes('w') && !flatScreenX)
    previewX = options.startBounds.x + options.startBounds.width - previewWidth;
  if (screenHandle.includes('n') && !flatScreenY)
    previewY = options.startBounds.y + options.startBounds.height - previewHeight;

  // Where the extent's left and top move to, as a frame value: a position stores the extent,
  // and `anchorFrameOrigin` maps the frame's start to the extent's start. A turned floating
  // picture turns about the extent centre at every angle, so its extent keeps the preview's
  // centre. At an angle that is not a quarter turn the preview scales the turned box, which
  // only approximates the box of the resized extent; the committed centre is exact.
  const turnedFloat = turnedFrame;
  const left = turnedFloat
    ? previewX + (previewWidth - options.startBounds.width) / 2 - (widthPt - startWidthPt) / 2
    : previewX;
  const top = turnedFloat
    ? previewY + (previewHeight - options.startBounds.height) / 2 - (heightPt - startHeightPt) / 2
    : previewY;
  const movesX =
    (screenHandle.includes('w') && !flatScreenX) ||
    (turnedFloat && Math.abs(left - options.startBounds.x) > 1e-9);
  const movesY =
    (screenHandle.includes('n') && !flatScreenY) ||
    (turnedFloat && Math.abs(top - options.startBounds.y) > 1e-9);
  let position: DrawingPositionInput | null = null;
  if (
    options.kind === 'anchored' &&
    options.startPosition &&
    (movesX ||
      movesY ||
      (options.anchorFrameOrigin &&
        ((options.startPosition.horizontalEmu === undefined && widthPt !== startWidthPt) ||
          (options.startPosition.verticalEmu === undefined && heightPt !== startHeightPt))))
  ) {
    if (options.startPosition.mode === 'simple') {
      const deltaXEmu = movesX ? pointsToEmu(left - options.startBounds.x) : 0;
      const deltaYEmu = movesY ? pointsToEmu(top - options.startBounds.y) : 0;
      position = Object.freeze({
        mode: 'simple' as const,
        horizontalEmu: (options.startPosition.horizontalEmu ?? 0) + deltaXEmu,
        verticalEmu: (options.startPosition.verticalEmu ?? 0) + deltaYEmu,
      });
    } else if (options.anchorFrameOrigin) {
      position = Object.freeze({
        mode: 'frame' as const,
        ...(options.startPosition.relativeToH !== undefined
          ? { relativeToH: options.startPosition.relativeToH }
          : {}),
        ...(options.startPosition.relativeToV !== undefined
          ? { relativeToV: options.startPosition.relativeToV }
          : {}),
        ...(movesX ||
        (options.startPosition.horizontalEmu === undefined && widthPt !== startWidthPt)
          ? { horizontalEmu: pointsToEmu(left - options.anchorFrameOrigin.x) }
          : options.startPosition.horizontalEmu !== undefined
            ? { horizontalEmu: options.startPosition.horizontalEmu }
            : {}),
        ...(movesY ||
        (options.startPosition.verticalEmu === undefined && heightPt !== startHeightPt)
          ? { verticalEmu: pointsToEmu(top - options.anchorFrameOrigin.y) }
          : options.startPosition.verticalEmu !== undefined
            ? { verticalEmu: options.startPosition.verticalEmu }
            : {}),
      });
    } else {
      const deltaXEmu = movesX ? pointsToEmu(left - options.startBounds.x) : 0;
      const deltaYEmu = movesY ? pointsToEmu(top - options.startBounds.y) : 0;
      position = Object.freeze({
        mode: 'frame' as const,
        ...(options.startPosition.horizontalEmu !== undefined
          ? { horizontalEmu: options.startPosition.horizontalEmu + deltaXEmu }
          : {}),
        ...(options.startPosition.verticalEmu !== undefined
          ? { verticalEmu: options.startPosition.verticalEmu + deltaYEmu }
          : {}),
        ...(options.startPosition.relativeToH !== undefined
          ? { relativeToH: options.startPosition.relativeToH }
          : {}),
        ...(options.startPosition.relativeToV !== undefined
          ? { relativeToV: options.startPosition.relativeToV }
          : {}),
      });
    }
  }

  return Object.freeze({
    widthEmu: pointsToEmu(widthPt),
    heightEmu: pointsToEmu(heightPt),
    previewBounds: Object.freeze({
      x: previewX,
      y: previewY,
      width: previewWidth,
      height: previewHeight,
    }),
    position,
  });
}

/**
 * An {@link ImageOverlayScrollPort} over a real scroll container.
 *
 * Reports the delta the element ACTUALLY scrolled, converted back to points — at the end of the
 * document that is less than asked for, and the overlay must not move the image further than the
 * page travelled.
 */
export function createImageOverlayScrollPort(
  scroller: HTMLElement,
  paintScale: number
): { scrollBy(deltaYPoints: number): number } {
  return Object.freeze({
    scrollBy(deltaYPoints: number): number {
      if (!Number.isFinite(deltaYPoints) || deltaYPoints === 0) return 0;
      const before = scroller.scrollTop;
      scroller.scrollTop += deltaYPoints * paintScale;
      return (scroller.scrollTop - before) / paintScale;
    },
  });
}

/**
 * The committed result of a whole drag, recomputed from the release coordinates.
 *
 * Recomputed rather than accumulated from the per-frame previews, so rounding applied once per
 * frame cannot add up into a final extent that differs from where the pointer actually stopped.
 */
export interface FinalizedImageOverlayInteraction extends ImageResizeResult {
  readonly position: DrawingPositionInput | null;
}

/** The stored offset, or the shown one when the float shows more than half a point away. */
function shownOffsetEmu(stored: number | undefined, shownPt: number): number {
  const shown = pointsToEmu(shownPt);
  return stored !== undefined && Math.abs(stored - shown) <= pointsToEmu(0.5) ? stored : shown;
}

/**
 * The position a move or nudge of a floating drawing starts from: its stored position, with
 * the horizontal offset (`wp:posOffset`, ECMA-376 Part 1, 20.4.2.12) taken from where the frame
 * shows. A wrapping float can show away from its stored offset, because it stays inside the
 * page or its table cell (`layout/float-placement.ts`); a move then starts from what the user
 * sees. A `simple` position, or one with no frame origin, comes back unchanged.
 *
 * @public
 */
export function shownImagePosition(
  start: DrawingPositionInput,
  frameX: number,
  anchorFrameOrigin: AnchorFrameOrigin | null
): DrawingPositionInput {
  if (start.mode === 'simple' || !anchorFrameOrigin || start.horizontalEmu === undefined)
    return start;
  const horizontalEmu = shownOffsetEmu(start.horizontalEmu, frameX - anchorFrameOrigin.x);
  return horizontalEmu === start.horizontalEmu ? start : Object.freeze({ ...start, horizontalEmu });
}

/**
 * The position an arrow key gives a floating drawing: the shown place, moved by the delta.
 *
 * `wp:positionH` and `wp:positionV` (CT_PosH and CT_PosV, ECMA-376 Part 1, 20.4.2.10 and
 * 20.4.2.11) hold either an alignment or an offset. A key moves one axis, so only that axis
 * changes from an alignment to the offset that the page shows. The other axis keeps its
 * alignment. Returns `null` for a drawing with no stored position. While the target has no
 * `anchorFrameOrigin`, the shown place is not known, so an aligned axis does not move.
 *
 * @public
 */
export function nudgedImagePosition(
  target: Pick<SelectedDrawingOverlayTarget, 'x' | 'y' | 'position' | 'anchorFrameOrigin'>,
  deltaXPt: number,
  deltaYPt: number
): DrawingPositionInput | null {
  if (!target.position) return null;
  const start = shownImagePosition(target.position, target.x, target.anchorFrameOrigin);
  const origin = target.anchorFrameOrigin;
  if (start.mode === 'simple' || !origin)
    return computeMovedImagePosition(start, deltaXPt, deltaYPt);
  return computeMovedImagePosition(
    {
      ...start,
      ...(deltaXPt !== 0 && start.horizontalEmu === undefined
        ? { horizontalEmu: pointsToEmu(target.x - origin.x) }
        : {}),
      ...(deltaYPt !== 0 && start.verticalEmu === undefined
        ? { verticalEmu: pointsToEmu(target.y - origin.y) }
        : {}),
    },
    deltaXPt,
    deltaYPt
  );
}

/** Recompute the committed overlay result from release pointer coordinates. */
export function finalizeImageOverlayInteraction(options: {
  readonly session: ImageInteractionSession;
  readonly deltaXPt: number;
  readonly deltaYPt: number;
  readonly accumulatedScrollPt: number;
  readonly aspectLocked: boolean;
  readonly shiftKey: boolean;
  readonly textbox?: boolean;
  readonly anchorFrameOrigin: AnchorFrameOrigin | null;
}): FinalizedImageOverlayInteraction {
  if (options.session.mode === 'move') {
    const x = options.session.startBounds.x + options.deltaXPt;
    const y = options.session.startBounds.y + options.deltaYPt + options.accumulatedScrollPt;
    const position =
      options.session.startPosition &&
      computeMovedImagePosition(
        options.session.startPosition.mode === 'frame' && options.anchorFrameOrigin
          ? {
              ...options.session.startPosition,
              // A drag moves what is shown (`shownImagePosition`).
              horizontalEmu: shownOffsetEmu(
                options.session.startPosition.horizontalEmu,
                options.session.startBounds.x - options.anchorFrameOrigin.x
              ),
              verticalEmu:
                options.session.startPosition.verticalEmu ??
                pointsToEmu(options.session.startBounds.y - options.anchorFrameOrigin.y),
            }
          : options.session.startPosition,
        options.deltaXPt,
        options.deltaYPt + options.accumulatedScrollPt
      );
    return Object.freeze({
      widthEmu: options.session.startWidthEmu,
      heightEmu: options.session.startHeightEmu,
      previewBounds: Object.freeze({
        x,
        y,
        width: options.session.startBounds.width,
        height: options.session.startBounds.height,
      }),
      position: position ?? null,
    });
  }
  if (!options.session.handle) {
    return Object.freeze({
      widthEmu: options.session.startWidthEmu,
      heightEmu: options.session.startHeightEmu,
      previewBounds: options.session.startBounds,
      position: null,
    });
  }
  return computeImageResizeResult({
    handle: options.session.handle,
    startWidthEmu: options.session.startWidthEmu,
    startHeightEmu: options.session.startHeightEmu,
    startBounds: options.session.startBounds,
    startPosition: options.session.startPosition,
    anchorFrameOrigin: options.anchorFrameOrigin,
    deltaXPt: options.deltaXPt,
    deltaYPt: options.deltaYPt,
    transform: options.session.transform,
    ...(options.session.turnedFrame ? { turnedFrame: true } : {}),
    preserveAspect: resizePreservesAspect(
      options.session.handle,
      options.aspectLocked,
      options.shiftKey,
      options.textbox
    ),
    kind: options.session.kind,
  });
}
