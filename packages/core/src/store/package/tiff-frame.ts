// The first frame of a TIFF as RGBA, for the hosts that convert TIFF pictures to PNG. DOM-free:
// the browser port encodes the frame with a canvas; `convertTiffToPng` encodes it without one.

import type { ImageResourceLimits } from '../runtime/limits.ts';
import { MAX_RASTER_DPI, MIN_RASTER_DPI } from './png-physical-density.ts';
import type { RasterDensity } from './raster-png.ts';
import { boundDeflateStrips, type TiffDecodeNamespace } from './tiff-inflate.ts';

/** The slice of the TIFF decoder this reads. IFDs are read before any pixels are touched. */
interface TiffImageDirectory {
  readonly width: number;
  readonly height: number;
  readonly [tag: string]: unknown;
}

interface TiffDecoderModule {
  decode: ((buffer: ArrayBuffer) => TiffImageDirectory[]) & TiffDecodeNamespace;
  decodeImage(buffer: ArrayBuffer, ifd: TiffImageDirectory): void;
  toRGBA8(ifd: TiffImageDirectory): Uint8Array;
}

/** First element of a TIFF tag value, when it is a positive integer. */
function tiffTagInteger(directory: TiffImageDirectory, tag: string): number | null {
  const value = directory[tag];
  if (!Array.isArray(value) || value.length === 0) return null;
  const first = Number(value[0]);
  return Number.isSafeInteger(first) && first > 0 ? first : null;
}

/** XResolution and YResolution (RATIONAL), and ResolutionUnit (SHORT: 2 inch, 3 centimetre). */
const TAG_X_RESOLUTION = 't282';
const TAG_Y_RESOLUTION = 't283';
const TAG_RESOLUTION_UNIT = 't296';
const RESOLUTION_UNIT_CENTIMETRE = 3;
const CENTIMETRES_PER_INCH = 2.54;

/** First RATIONAL of a tag as a positive finite number. The decoder reads one as `[num, den]`. */
function tiffTagRational(directory: TiffImageDirectory, tag: string): number | null {
  const value = directory[tag];
  if (!Array.isArray(value) || !Array.isArray(value[0])) return null;
  const [numerator, denominator] = value[0] as unknown[];
  const ratio = Number(numerator) / Number(denominator);
  return Number.isFinite(ratio) && ratio > 0 ? ratio : null;
}

/**
 * The first directory's density in dots per inch, or null when it states none, uses no
 * absolute unit (ResolutionUnit 1), or falls outside the bounds a PNG density read accepts.
 * ResolutionUnit defaults to inches when absent.
 */
function tiffDensity(directory: TiffImageDirectory): RasterDensity | null {
  const x = tiffTagRational(directory, TAG_X_RESOLUTION);
  const y = tiffTagRational(directory, TAG_Y_RESOLUTION);
  if (x === null || y === null) return null;
  const unit = tiffTagInteger(directory, TAG_RESOLUTION_UNIT) ?? 2;
  if (unit !== 2 && unit !== RESOLUTION_UNIT_CENTIMETRE) return null;
  const scale = unit === RESOLUTION_UNIT_CENTIMETRE ? CENTIMETRES_PER_INCH : 1;
  const dpiX = x * scale;
  const dpiY = y * scale;
  const inBounds = (dpi: number) => dpi >= MIN_RASTER_DPI && dpi <= MAX_RASTER_DPI;
  return inBounds(dpiX) && inBounds(dpiY) ? { dpiX, dpiY } : null;
}

/** Byte size of one value of each TIFF field type, BYTE through IFD. */
const TIFF_FIELD_SIZES: Readonly<Record<number, number>> = {
  1: 1,
  2: 1,
  3: 2,
  4: 4,
  5: 8,
  6: 1,
  7: 1,
  8: 2,
  9: 4,
  10: 8,
  11: 4,
  12: 8,
  13: 4,
};

/**
 * Tags the decoder follows as further directories: SubIFDs, EXIF, GPS, DNG private data,
 * the maker note, and a vendor directory. It follows them with no visited set, and the first
 * page needs none of them.
 */
const TIFF_DIRECTORY_TAGS: ReadonlySet<number> = new Set([330, 34665, 34853, 37500, 50740, 61440]);

/**
 * Rewrites `bytes` in place so the decoder can read only the first directory, within the
 * buffer. The decoder walks the next-directory chain and nested directories with no visited
 * set, and loops over each entry's file-supplied value count; a directory that points back
 * at itself never ends. So the first directory's next pointer is zeroed, the tags that open
 * nested directories become an inert tag 0, and an entry whose values run past the end has
 * its count zeroed. False when the header or the first directory lies outside the bytes.
 */
function confineToFirstDirectory(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const mark = String.fromCharCode(bytes[0]!, bytes[1]!);
  if (mark !== 'II' && mark !== 'MM') return false;
  const little = mark === 'II';
  if (view.getUint16(2, little) !== 42) return false;
  const directoryAt = view.getUint32(4, little);
  if (directoryAt < 8 || directoryAt + 2 > bytes.length) return false;
  const count = view.getUint16(directoryAt, little);
  const nextAt = directoryAt + 2 + count * 12;
  if (nextAt + 4 > bytes.length) return false;
  view.setUint32(nextAt, 0, little);
  for (let index = 0; index < count; index += 1) {
    const at = directoryAt + 2 + index * 12;
    if (TIFF_DIRECTORY_TAGS.has(view.getUint16(at, little))) view.setUint16(at, 0, little);
    const size = TIFF_FIELD_SIZES[view.getUint16(at + 2, little)];
    if (size === undefined) continue;
    const length = view.getUint32(at + 4, little) * size;
    if (length > 4 && view.getUint32(at + 8, little) + length > bytes.length) {
      view.setUint32(at + 4, 0, little);
    }
  }
  return true;
}

/** The most bits one sample may hold. Baseline TIFF uses 1 to 16, floating point 32. */
const MAX_BITS_PER_SAMPLE = 32;
/** The most samples one pixel may hold: CMYK with alpha and a few extra channels. */
const MAX_SAMPLES_PER_PIXEL = 8;

/** A tag's first value when present, the default when absent, or null when present but unusable. */
function tiffTagOr(directory: TiffImageDirectory, tag: string, fallback: number): number | null {
  return directory[tag] === undefined ? fallback : tiffTagInteger(directory, tag);
}

/**
 * Whether the buffers the decoder sizes from the file fit the limits. The decoder allocates
 * `height × ceil(width × bits per pixel / 8)` bytes for the image, and one tile buffer for a
 * tiled image. Bits per pixel come from BitsPerSample (t258) and SamplesPerPixel (t277), or,
 * for two camera raw layouts, from StripByteCounts (t279) and RowsPerStrip (t278). All of them
 * are file-supplied, so each is bounded here before `decodeImage` runs. The extent check alone
 * leaves a tiny file free to ask for gigabytes through a large sample count.
 */
function decoderBuffersFit(
  directory: TiffImageDirectory,
  pixelWidth: number,
  pixelHeight: number,
  limits: ImageResourceLimits
): boolean {
  const bitsPerSample = tiffTagOr(directory, 't258', 1);
  const samplesPerPixel = tiffTagOr(directory, 't277', 1);
  if (bitsPerSample === null || samplesPerPixel === null) return false;
  if (bitsPerSample > MAX_BITS_PER_SAMPLE || samplesPerPixel > MAX_SAMPLES_PER_PIXEL) return false;
  // The decoder replaces bits per pixel for these layouts; refuse them rather than model them.
  if (directory['t50885'] !== undefined) return false;
  const photometric = tiffTagInteger(directory, 't262');
  if (photometric === 32803 && directory['t279'] !== undefined) return false;
  const bitsPerPixel = bitsPerSample * samplesPerPixel;
  const imageBytes = pixelHeight * Math.ceil((pixelWidth * bitsPerPixel) / 8);
  if (imageBytes > limits.maxDecodedBytes) return false;
  if (directory['t322'] === undefined) return true;
  const tileWidth = tiffTagInteger(directory, 't322');
  const tileHeight = tiffTagInteger(directory, 't323');
  if (tileWidth === null || tileHeight === null) return false;
  if (tileWidth > limits.maxDimension || tileHeight > limits.maxDimension) return false;
  return Math.ceil((tileWidth * tileHeight * bitsPerPixel) / 8) <= limits.maxDecodedBytes;
}

/** A decoded TIFF frame. */
export interface DecodedTiffFrame {
  readonly rgba: Uint8Array;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  /** The first directory's density, when it states a usable one. */
  readonly density: RasterDensity | null;
}

/**
 * First TIFF frame as RGBA, lazily importing the decoder so only documents that contain
 * one load it. Null when the bytes carry no decodable image or exceed the limits.
 *
 * The declared extent is read from the first IFD and checked against the resource limits
 * before any pixel buffer is allocated, and the decoded buffer must match that extent
 * exactly — a decoder that reports one size and returns another is refused rather than
 * trusted. Only the first image is read: a multi-page TIFF shows its first page, and the
 * decoder sees a copy confined to that directory (`confineToFirstDirectory`).
 */
export async function decodeTiffFrame(
  bytes: Uint8Array,
  limits: ImageResourceLimits
): Promise<DecodedTiffFrame | null> {
  // One copy, not two: `slice` already detaches from the caller's buffer and rebases to 0,
  // so its `buffer` is exactly the region the decoder should see. TIFFs run to megabytes.
  const copy = bytes.slice();
  if (!confineToFirstDirectory(copy)) return null;
  const buffer = copy.buffer;
  const imported = (await import('utif2')) as unknown as TiffDecoderModule & {
    default?: TiffDecoderModule;
  };
  const decoder = imported.default ?? imported;
  boundDeflateStrips(decoder.decode);

  const page = decoder.decode(buffer)[0];
  if (!page) return null;
  const pixelWidth = tiffTagInteger(page, 't256');
  const pixelHeight = tiffTagInteger(page, 't257');
  if (pixelWidth === null || pixelHeight === null) return null;
  if (pixelWidth > limits.maxDimension || pixelHeight > limits.maxDimension) return null;
  if (pixelWidth > limits.maxPixels / pixelHeight) return null;
  const pixelCount = pixelWidth * pixelHeight;
  if (pixelCount * 4 > limits.maxDecodedBytes) return null;
  if (!decoderBuffersFit(page, pixelWidth, pixelHeight, limits)) return null;

  decoder.decodeImage(buffer, page);
  if (page.width !== pixelWidth || page.height !== pixelHeight) return null;
  const rgba = decoder.toRGBA8(page);
  if (rgba.length !== pixelCount * 4) return null;
  return Object.freeze({ rgba, pixelWidth, pixelHeight, density: tiffDensity(page) });
}
