// TIFF to PNG with no DOM, for the server image port and for a TIFF picture that the editor
// inserts. An Image part may have any image content type, image/tiff included (ECMA-376 Part 1
// §15.2.14). The editor paints a TIFF part only through a converter (`PreservedImageMime`), so
// an inserted TIFF is stored as the PNG this returns, and the picture's `a:blip` (`CT_Blip`,
// §20.1.8.13) names that PNG part.

import type { ImageResourceLimits } from '../runtime/limits.ts';
import { validateTiffHeader } from './image-resources.ts';
import { encodeRgbaPng } from './raster-png.ts';
import { decodeTiffFrame } from './tiff-frame.ts';

/**
 * The result of {@link convertTiffToPng}. `oversize` means the bytes, the first image's declared
 * extent, or its decoded size exceed the limits. `invalid` means the bytes carry no first image
 * that the decoder reads.
 *
 * @public
 */
export type TiffToPngResult =
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly reason: 'invalid' | 'oversize' };

/**
 * The first image of a TIFF as PNG bytes, with no DOM. A multi-page TIFF gives its first page.
 * The PNG records the TIFF resolution in a `pHYs` chunk, so the picture keeps its physical
 * size. The input size and the declared extent are checked against `limits` first, and the
 * decoder's buffer sizes before it allocates them. A decoder failure on damaged pixel data
 * rejects the promise. Run the PNG through the usual raster checks before you insert it.
 *
 * @public
 */
export async function convertTiffToPng(
  bytes: Uint8Array,
  limits: ImageResourceLimits
): Promise<TiffToPngResult> {
  if (bytes.byteLength > limits.maxEncodedBytes) return { ok: false, reason: 'oversize' };
  const header = validateTiffHeader(bytes);
  if (header === null) return { ok: false, reason: 'invalid' };
  if (
    header.pixelWidth > limits.maxDimension ||
    header.pixelHeight > limits.maxDimension ||
    header.pixelWidth > limits.maxPixels / header.pixelHeight ||
    header.pixelWidth * header.pixelHeight * 4 > limits.maxDecodedBytes
  ) {
    return { ok: false, reason: 'oversize' };
  }
  const frame = await decodeTiffFrame(bytes, limits);
  if (frame === null) return { ok: false, reason: 'invalid' };
  const png = encodeRgbaPng(
    frame.rgba,
    frame.pixelWidth,
    frame.pixelHeight,
    frame.density ?? undefined
  );
  return { ok: true, bytes: png };
}
