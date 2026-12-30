// The size and position `setImageProperties` gives a picture's frame.
//
// `a:srcRect` (CT_RelativeRect, ECMA-376 Part 1, 20.1.8.55) says which part of the image fills
// the frame. The frame's size is `wp:extent` (CT_PositiveSize2D, 20.4.2.7). A crop alone would
// thus stretch the visible part over the old frame. So a crop also sizes the frame to the
// visible part, and the picture keeps its scale. A floating picture moves so that the visible
// part stays where it is on the page.

import type { EditorCommand, ExecResult, SelectedImageState } from '../contracts/editor.ts';
import {
  positionInputFromPropertiesCommand,
  propertiesCommandHasPositionFields,
  validateDrawingPositionInput,
} from '../store/package/drawing-position-input.ts';
import type {
  DrawingPositionInput,
  DrawingTransform,
} from '../store/package/drawing-projection.ts';
import type { ImageCropPercent } from '../store/package/image-crop-units.ts';
import { ST_POSITIVE_COORDINATE_MAX } from '../store/package/ooxml-drawing-rules.ts';

type PropertiesCommand = Extract<EditorCommand, { type: 'setImageProperties' }>;
type FrameImage = Pick<
  SelectedImageState,
  'widthEmu' | 'heightEmu' | 'crop' | 'intrinsic' | 'kind' | 'canMove' | 'position'
>;

/** What changes in the frame. An absent member stays as it is. */
export interface ImageFrameChange {
  readonly extentEmu?: Readonly<{ cx: number; cy: number }>;
  readonly position?: DrawingPositionInput;
}

/** How a frame turns and flips about its centre (`a:xfrm`, CT_Transform2D, 20.1.7.6). */
type Turn = Pick<DrawingTransform, 'rotationDegrees' | 'flipHorizontal' | 'flipVertical'>;

const UPRIGHT: Turn = {
  rotationDegrees: 0,
  flipHorizontal: false,
  flipVertical: false,
};

/** The part of the image that shows between two opposite edges, 0 to 1 without negative edges. */
const shown = (near: number, far: number) => 1 - (near + far) / 100;

/** `size` when `before` of the image shows, scaled to the size at which `after` shows. */
function sizeShowing(size: number, before: number, after: number): number {
  // An empty crop shows nothing, so it gives no scale to keep.
  if (before === after || !(before > 0)) return size;
  return Math.max(1, Math.round((size / before) * after));
}

/** The size of the whole image at its own resolution, in EMU, or null when it is not known. */
function naturalSize(image: FrameImage) {
  if (!image.intrinsic) return null;
  const cx = (image.intrinsic.pixelWidth * 914_400) / image.intrinsic.dpiX;
  const cy = (image.intrinsic.pixelHeight * 914_400) / image.intrinsic.dpiY;
  return Number.isFinite(cx) && Number.isFinite(cy) && cx > 0 && cy > 0 ? { cx, cy } : null;
}

/**
 * The offsets that keep the visible part of a floating picture in place while its frame goes
 * from the crop and size in `image` to `crop` and `next`. A frame turns and flips about its
 * centre, so the centre moves by the turned distance between the two visible parts. An axis
 * that is aligned, not offset, keeps its alignment. An axis that does not move is absent.
 */
function offsetsAfterCrop(
  image: FrameImage,
  crop: ImageCropPercent,
  next: Readonly<{ cx: number; cy: number }>,
  { rotationDegrees, flipHorizontal, flipVertical }: Turn
): Pick<DrawingPositionInput, 'horizontalEmu' | 'verticalEmu'> {
  const from = image.position;
  if (image.kind !== 'anchored' || !image.canMove || !from) return {};
  const was = image.crop;
  const wide = shown(was.left, was.right);
  const high = shown(was.top, was.bottom);
  if (!(wide > 0) || !(high > 0)) return {};
  const alongX = (crop.left - was.left - (crop.right - was.right)) / 200;
  const alongY = (crop.top - was.top - (crop.bottom - was.bottom)) / 200;
  const x = (image.widthEmu / wide) * alongX * (flipHorizontal ? -1 : 1);
  const y = (image.heightEmu / high) * alongY * (flipVertical ? -1 : 1);
  const turn = (rotationDegrees * Math.PI) / 180;
  const moved = (offset: number | undefined, sizeChange: number, centre: number) => {
    const to = offset === undefined ? undefined : Math.round(offset - sizeChange / 2 + centre);
    return to === offset ? undefined : to;
  };
  return {
    horizontalEmu: moved(
      from.horizontalEmu,
      next.cx - image.widthEmu,
      x * Math.cos(turn) - y * Math.sin(turn)
    ),
    verticalEmu: moved(
      from.verticalEmu,
      next.cy - image.heightEmu,
      x * Math.sin(turn) + y * Math.cos(turn)
    ),
  };
}

/**
 * The frame that `command` gives `image`, or the refusal. A crop comes first: it sizes the frame
 * and moves a floating picture. Then each size and position field in the command replaces its
 * own value only. So one command gives the same frame as the crop and then the other fields.
 * The natural size is the size of the visible part, and a size field replaces its side.
 */
export function imageFrameChange(
  command: PropertiesCommand,
  image: FrameImage,
  transform: Turn | null
): ImageFrameChange | Extract<ExecResult, { ok: false }> {
  if (command.wrap === 'inline' && propertiesCommandHasPositionFields(command))
    return { ok: false, code: 'invalidArgs', reason: 'an inline picture has no position' };
  const crop = command.crop ?? image.crop;
  const wide = shown(crop.left, crop.right);
  const high = shown(crop.top, crop.bottom);
  const cropped = {
    cx: sizeShowing(image.widthEmu, shown(image.crop.left, image.crop.right), wide),
    cy: sizeShowing(image.heightEmu, shown(image.crop.top, image.crop.bottom), high),
  };
  // What the crop alone moves and sizes. An inline picture has no offsets to move.
  const moved =
    command.crop === undefined || command.wrap === 'inline'
      ? {}
      : offsetsAfterCrop(image, crop, cropped, transform ?? UPRIGHT);
  const fromCrop = {
    horizontalEmu: command.horizontalEmu === undefined ? moved.horizontalEmu : undefined,
    verticalEmu: command.verticalEmu === undefined ? moved.verticalEmu : undefined,
  };
  const tooLarge =
    (command.widthEmu === undefined && cropped.cx > ST_POSITIVE_COORDINATE_MAX) ||
    (command.heightEmu === undefined && cropped.cy > ST_POSITIVE_COORDINATE_MAX);
  if (
    command.crop !== undefined &&
    ((tooLarge && !command.resetToNaturalSize) ||
      !validateDrawingPositionInput(positionInputFromPropertiesCommand(fromCrop, image)))
  )
    return { ok: false, code: 'invalidArgs', reason: 'the picture is too large without its crop' };

  const placed = {
    horizontalEmu: command.horizontalEmu ?? fromCrop.horizontalEmu,
    verticalEmu: command.verticalEmu ?? fromCrop.verticalEmu,
    relativeToH: command.relativeToH,
    relativeToV: command.relativeToV,
  };
  const position = propertiesCommandHasPositionFields(placed)
    ? positionInputFromPropertiesCommand(placed, image)
    : undefined;
  let extentEmu = { cx: command.widthEmu ?? cropped.cx, cy: command.heightEmu ?? cropped.cy };
  if (command.resetToNaturalSize) {
    const natural = naturalSize(image);
    if (!natural)
      return {
        ok: false,
        code: 'invalidArgs',
        reason: 'natural size is unavailable for this image',
      };
    extentEmu = {
      cx: command.widthEmu ?? Math.max(1, Math.round(natural.cx * (wide > 0 ? wide : 1))),
      cy: command.heightEmu ?? Math.max(1, Math.round(natural.cy * (high > 0 ? high : 1))),
    };
  }
  const sized =
    command.resetToNaturalSize || command.widthEmu !== undefined || command.heightEmu !== undefined;
  const same = extentEmu.cx === image.widthEmu && extentEmu.cy === image.heightEmu;
  return { ...(same && !sized ? {} : { extentEmu }), ...(position ? { position } : {}) };
}
