import type { SelectedImageState } from '@docx-editor.dev/core/contracts/editor';
import { emuToPoints, pointsToEmu } from './normalizeImageFile';

type Side = 'width' | 'height';

/** The size and crop fields of the image dialog, as the user typed them. */
export interface ImageSizeDraft {
  widthPoints: string;
  heightPoints: string;
  cropLeft: string;
  cropTop: string;
  cropRight: string;
  cropBottom: string;
  lockAspect: boolean;
  /**
   * The size of the whole image, without its crop, at the scale in the size fields. In EMU,
   * not rounded. A side is null while its field has no size or the crop hides all of it.
   */
  whole: Record<Side, number | null>;
  /** Whether the user asked for the natural size and typed no other size after that. */
  naturalSize: boolean;
}

type ImageCrop = SelectedImageState['crop'];

const SIDES = ['width', 'height'] as const;
const FIELD = { width: 'widthPoints', height: 'heightPoints' } as const;

function parsePercent(value: string): number | null {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) return null;
  return parsed;
}

/** A size in points: positive, or 0 for the flat axis of a straight line (`allowZero`). */
function parsePoints(value: string, allowZero: boolean): number | null {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || (parsed === 0 && !allowZero)) return null;
  return parsed;
}

/** The crop in the fields, or null when a field holds no percentage. */
function cropFromDraft(draft: ImageSizeDraft): ImageCrop | null {
  const left = parsePercent(draft.cropLeft);
  const top = parsePercent(draft.cropTop);
  const right = parsePercent(draft.cropRight);
  const bottom = parsePercent(draft.cropBottom);
  if (left === null || top === null || right === null || bottom === null) return null;
  return { left, top, right, bottom };
}

const sameCrop = (a: ImageCrop, b: ImageCrop) =>
  a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom;

/** The part of each side that `crop` shows, 0 to 1. */
const shownBy = (crop: ImageCrop): Record<Side, number> => ({
  width: 1 - (crop.left + crop.right) / 100,
  height: 1 - (crop.top + crop.bottom) / 100,
});

const sizeOf = (image: SelectedImageState): Record<Side, number> => ({
  width: image.widthEmu,
  height: image.heightEmu,
});

/** The size of the whole of `image` at its scale, in EMU. */
function wholeOf(image: SelectedImageState): Record<Side, number | null> {
  const shown = shownBy(image.crop);
  const size = sizeOf(image);
  const whole = (side: Side) => (shown[side] > 0 ? size[side] / shown[side] : null);
  return { width: whole('width'), height: whole('height') };
}

/** The frame that shows `part` of a `whole` side, in EMU, as the editor computes it. */
const frameOf = (whole: number, part: number) =>
  whole === 0 ? 0 : Math.max(1, Math.round(whole * part));

/** `draft` with the size of the part that its crop shows in the size fields of `sides`. */
function showSizes<Draft extends ImageSizeDraft>(draft: Draft, sides: readonly Side[]): Draft {
  const crop = cropFromDraft(draft);
  if (!crop) return draft;
  const shown = shownBy(crop);
  const next = { ...draft };
  for (const side of sides) {
    const whole = draft.whole[side];
    if (whole !== null && shown[side] > 0)
      next[FIELD[side]] = String(emuToPoints(frameOf(whole, shown[side])));
  }
  return next;
}

/** The size and crop fields for `image`. */
export function sizeDraftFrom(image: SelectedImageState): ImageSizeDraft {
  return {
    widthPoints: String(emuToPoints(image.widthEmu)),
    heightPoints: String(emuToPoints(image.heightEmu)),
    cropLeft: String(image.crop.left),
    cropTop: String(image.crop.top),
    cropRight: String(image.crop.right),
    cropBottom: String(image.crop.bottom),
    lockAspect: image.locks.changeAspect,
    whole: wholeOf(image),
    naturalSize: false,
  };
}

/** `draft` with the crop fields in `patch`. The size fields follow, so the scale stays. */
export function withCrop<Draft extends ImageSizeDraft>(
  draft: Draft,
  patch: Partial<Pick<ImageSizeDraft, 'cropLeft' | 'cropTop' | 'cropRight' | 'cropBottom'>>
): Draft {
  return showSizes({ ...draft, ...patch }, SIDES);
}

/**
 * `draft` with `text` in the size field of `side`. With the aspect lock, the other side takes
 * the scale that keeps the proportions of the picture, not those of its frame.
 */
export function withSize<Draft extends ImageSizeDraft>(
  draft: Draft,
  side: Side,
  text: string,
  image: SelectedImageState
): Draft {
  const typed = { ...draft, naturalSize: false, [FIELD[side]]: text } as Draft;
  const points = parsePoints(text, sizeOf(image)[side] === 0);
  const shown = shownBy(cropFromDraft(draft) ?? image.crop)[side];
  const size = points !== null && shown > 0 ? pointsToEmu(points) / shown : null;
  const other = side === 'width' ? 'height' : 'width';
  const basis = wholeOf(image);
  const from = basis[side];
  const to = basis[other];
  // A straight line's flat side stays flat: no ratio links its two sides.
  const linked = draft.lockAspect && size !== null && !!from && !!to;
  typed.whole = {
    ...draft.whole,
    [side]: size,
    ...(linked ? { [other]: (size / from) * to } : {}),
  };
  return linked ? showSizes(typed, [other]) : typed;
}

/** `draft` at the natural size of the part of `image` that its crop shows. */
export function withNaturalSize<Draft extends ImageSizeDraft>(
  draft: Draft,
  image: SelectedImageState
): Draft {
  if (!image.intrinsic) return draft;
  const { pixelWidth, pixelHeight, dpiX, dpiY } = image.intrinsic;
  const whole = {
    width: (pixelWidth * 914_400) / dpiX,
    height: (pixelHeight * 914_400) / dpiY,
  };
  return showSizes({ ...draft, whole, naturalSize: true }, SIDES);
}

/** What the size and crop fields ask of `setImageProperties`. */
export interface ImageSizeChange {
  widthEmu?: number;
  heightEmu?: number;
  crop?: ImageCrop;
  resetToNaturalSize?: boolean;
}

/**
 * The change from `image` to the fields, or the error to show. A size that the crop alone gives
 * is left out, since the editor computes it without rounding. The fields hold rounded points,
 * so the sizes are compared in rounded points.
 */
export function sizeChangeFromDraft(
  draft: ImageSizeDraft,
  image: SelectedImageState
): ImageSizeChange | 'invalidDimensions' | 'invalidCrop' | 'emptyCrop' {
  const change: ImageSizeChange = {};
  if (image.canCrop) {
    const crop = cropFromDraft(draft);
    if (!crop) return 'invalidCrop';
    if (!sameCrop(crop, image.crop)) {
      const shown = shownBy(crop);
      if (!(shown.width > 0) || !(shown.height > 0)) return 'emptyCrop';
      change.crop = crop;
    }
  }
  if (!image.canResize) return change;
  const size = sizeOf(image);
  const whole = wholeOf(image);
  const shown = change.crop && shownBy(change.crop);
  /** The typed size of `side`, undefined when the crop alone gives it, or null for no size. */
  const typed = (side: Side) => {
    const points = parsePoints(draft[FIELD[side]], size[side] === 0);
    if (points === null) return null;
    const from = whole[side];
    const alone = shown && from !== null ? frameOf(from, shown[side]) : size[side];
    return points === emuToPoints(alone) ? undefined : pointsToEmu(points);
  };
  const widthEmu = typed('width');
  const heightEmu = typed('height');
  if (widthEmu === null || heightEmu === null) return 'invalidDimensions';
  if (draft.naturalSize) {
    if (widthEmu !== undefined || heightEmu !== undefined || change.crop)
      change.resetToNaturalSize = true;
    return change;
  }
  if (widthEmu !== undefined) change.widthEmu = widthEmu;
  if (heightEmu !== undefined) change.heightEmu = heightEmu;
  return change;
}
