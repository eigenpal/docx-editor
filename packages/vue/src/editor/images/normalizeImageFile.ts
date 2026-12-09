// Client-side image preflight before `executeImageCommand`.
//
// Signature sniffing and dimension bounds mirror the package trust boundary; bytes are read
// once and passed through without creating object URLs. `prepareImageBytes` also converts a
// TIFF to PNG, because a TIFF part paints only through a converter.

import {
  convertTiffToPng,
  DEFAULT_IMAGE_RESOURCE_LIMITS,
  sniffImageMime,
  validateRasterHeader,
  type SupportedImageMime,
} from '@docx-editor.dev/core/editor';
import { IMAGE_RESOURCE_HARD_CEILINGS } from '@docx-editor.dev/core/store';

const EMU_PER_POINT = 12_700;
const DEFAULT_DPI = 96;

export type NormalizedImagePayload =
  | {
      readonly ok: true;
      readonly bytes: Uint8Array;
      readonly mime: SupportedImageMime;
      readonly widthPoints: number;
      readonly heightPoints: number;
    }
  | {
      readonly ok: false;
      /** i18n key under `imageInsert.errors.*` suitable for `t()`. */
      readonly reasonKey: string;
    };

function isSupportedMime(mime: string): mime is SupportedImageMime {
  return mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/gif';
}

function naturalPoints(
  pixelWidth: number,
  pixelHeight: number,
  dpiX: number,
  dpiY: number
): {
  readonly widthPoints: number;
  readonly heightPoints: number;
} {
  const widthPoints = (pixelWidth * 72) / dpiX;
  const heightPoints = (pixelHeight * 72) / dpiY;
  return {
    widthPoints: Math.max(1, Math.round(widthPoints * 100) / 100),
    heightPoints: Math.max(1, Math.round(heightPoints * 100) / 100),
  };
}

/**
 * Preflight PNG, JPEG, or GIF bytes for insert/replace. Never allocates from file-supplied
 * dimensions alone. A TIFF refuses with `imageInsert.errors.unsupportedFormat`; use
 * {@link prepareImageBytes} to convert it to PNG first.
 */
export function normalizeImageBytes(bytes: Uint8Array): NormalizedImagePayload {
  const limits = DEFAULT_IMAGE_RESOURCE_LIMITS;
  if (bytes.byteLength === 0) {
    return { ok: false, reasonKey: 'imageInsert.errors.emptyFile' };
  }
  if (bytes.byteLength > limits.maxEncodedBytes) {
    return { ok: false, reasonKey: 'imageInsert.errors.oversize' };
  }
  const sniffed = sniffImageMime(bytes);
  if (!isSupportedMime(sniffed)) {
    if (sniffed === 'image/svg+xml' || sniffed === 'image/tiff') {
      return { ok: false, reasonKey: 'imageInsert.errors.unsupportedFormat' };
    }
    return { ok: false, reasonKey: 'imageInsert.errors.invalidSignature' };
  }
  const header = validateRasterHeader(bytes, sniffed);
  if (!header) {
    return { ok: false, reasonKey: 'imageInsert.errors.invalidSignature' };
  }
  const pixels = header.pixelWidth * header.pixelHeight;
  if (
    pixels > limits.maxPixels ||
    header.pixelWidth > limits.maxDimension ||
    header.pixelHeight > limits.maxDimension
  ) {
    return { ok: false, reasonKey: 'imageInsert.errors.oversize' };
  }
  const { widthPoints, heightPoints } = naturalPoints(
    header.pixelWidth,
    header.pixelHeight,
    header.dpiX ?? DEFAULT_DPI,
    header.dpiY ?? DEFAULT_DPI
  );
  return Object.freeze({
    ok: true,
    bytes,
    mime: sniffed,
    widthPoints,
    heightPoints,
  });
}

/**
 * Limits for a TIFF that converts on insert. The document stores the PNG, which still takes
 * the default limits in {@link normalizeImageBytes}, so the TIFF itself may use the encoded-size
 * ceiling: an uncompressed colour page scan at 300 DPI is about 35 MB. Decoded size and extent
 * keep the defaults.
 */
const TIFF_INPUT_LIMITS = Object.freeze({
  ...DEFAULT_IMAGE_RESOURCE_LIMITS,
  maxEncodedBytes: IMAGE_RESOURCE_HARD_CEILINGS.maxEncodedBytes,
});

/**
 * Check picture bytes for insert, and convert a TIFF to PNG. Accepts PNG, JPEG, GIF, and TIFF.
 *
 * - A TIFF converts to PNG: the first page of a multi-page TIFF. The payload carries the PNG
 *   bytes, so the document stores a PNG. Other formats pass through unchanged.
 * - The size comes from the PNG `pHYs` chunk or the TIFF resolution tags. Other pictures, and
 *   files without a resolution, use 96 DPI.
 * - A TIFF file can be up to 64 MB; the stored PNG, like every other picture, up to 32 MB.
 * - A refusal carries an `imageInsert.errors.*` key for `t()`: `oversize`, `invalidSignature`,
 *   `unsupportedFormat`, or `emptyFile`.
 *
 * Use {@link normalizeImageBytes} for a synchronous check without TIFF support.
 */
export async function prepareImageBytes(bytes: Uint8Array): Promise<NormalizedImagePayload> {
  if (
    bytes.byteLength === 0 ||
    bytes.byteLength > TIFF_INPUT_LIMITS.maxEncodedBytes ||
    sniffImageMime(bytes) !== 'image/tiff'
  ) {
    return normalizeImageBytes(bytes);
  }
  let converted: Awaited<ReturnType<typeof convertTiffToPng>>;
  try {
    converted = await convertTiffToPng(bytes, TIFF_INPUT_LIMITS);
  } catch {
    // The decoder rejects damaged strip or compression data. The file is not a usable TIFF.
    return { ok: false, reasonKey: 'imageInsert.errors.invalidSignature' };
  }
  if (!converted.ok) {
    return {
      ok: false,
      reasonKey:
        converted.reason === 'oversize'
          ? 'imageInsert.errors.oversize'
          : 'imageInsert.errors.invalidSignature',
    };
  }
  return normalizeImageBytes(converted.bytes);
}

/** Convert layout EMU to display points for properties UI. */
export function emuToPoints(emu: number): number {
  return Math.round((emu / EMU_PER_POINT) * 100) / 100;
}

/** Convert display points to layout EMU for engine commands. */
export function pointsToEmu(points: number): number {
  return Math.round(points * EMU_PER_POINT);
}
