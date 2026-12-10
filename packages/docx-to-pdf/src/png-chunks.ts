/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The checked structure and image data of a PNG.
//
// Every byte of a picture comes from the document. The chunks are read with bounds checks, and
// the image data is inflated within the size the header implies, with valid filter bytes,
// before any PNG path uses it. The loops over the samples pause after each slice
// (`png-pace.ts`), so a large picture does not hold the event loop.
import { createInflate, createInflateRaw } from 'node:zlib';
import { PngPace } from './png-pace.ts';

// The caps are the image hard ceilings of core (`IMAGE_RESOURCE_HARD_CEILINGS` in
// packages/core/src/store/runtime/limits.ts). Core checks a picture against its own limits
// first, and those limits never pass these ceilings, so this module is never looser than core.
// It applies them again because a metafile can hold a PNG that core does not check.

/** Inflated image data above this size is refused: core's `maxDecodedBytes` ceiling. */
export const MAX_DECODED_BYTES = 512 * 1024 * 1024;
/**
 * Pictures with more pixels are refused. Core refuses a picture whose pixels at four bytes
 * each pass `maxDecodedBytes` (`checkedDecodedRgbaBytes`), so its ceiling is 2^27 pixels.
 */
export const MAX_PIXELS = MAX_DECODED_BYTES / 4;
/** A wider or taller picture is refused: core's `maxDimension` ceiling. */
export const MAX_DIMENSION = 65_536;

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
/** Inflated bytes that each step of the zlib stream hands over. */
const INFLATE_CHUNK = 64 * 1024;
/** Channels for each PNG colour type; 0 for a type PNG does not define. */
const CHANNELS = [1, 0, 3, 1, 2, 0, 4] as const;
/** The bit depths PNG allows for each colour type. */
const DEPTHS: Readonly<Record<number, readonly number[]>> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};
// Adam7 pass origins and steps.
const PASS_X = [0, 4, 0, 2, 0, 1, 0] as const;
const PASS_Y = [0, 0, 4, 0, 2, 0, 1] as const;
const STEP_X = [8, 8, 4, 4, 2, 2, 1] as const;
const STEP_Y = [8, 8, 8, 4, 4, 2, 2] as const;

/** A PNG whose structure or image data is not sound. The picture is not embedded. */
export class PngDataError extends Error {
  constructor(message: string) {
    super(`PNG image data is not valid: ${message}`);
    this.name = 'PngDataError';
  }
}

/** The IHDR facts and the joined image data of a structurally sound PNG. */
export interface PngChunks {
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly colourType: number;
  readonly interlaced: boolean;
  /** Not interlaced. The compression and filter methods are always the standard ones. */
  readonly plain: boolean;
  /** A tRNS chunk of the length its colour type defines. */
  readonly transparency: boolean;
  /** The PLTE entries of a palette PNG; undefined for other colour types. */
  readonly palette: Uint8Array | undefined;
  /** The tRNS chunk when `transparency`. */
  readonly trns: Uint8Array | undefined;
  /** The joined IDAT chunks, a zlib stream. */
  readonly data: Uint8Array;
}

/** A PNG whose image data inflated to the expected size with valid filter bytes. */
export interface ValidPng extends Omit<PngChunks, 'data'> {
  /**
   * The zlib stream of exactly `rows`, or null when the file's stream cannot be used as it is:
   * its checksum is wrong or missing, or it ends before the last scanline. A path that needs a
   * compressed stream then compresses `rows`.
   */
  readonly data: Uint8Array | null;
  /** The inflated, still filtered scanlines. A path that unfilters them owns them. */
  readonly rows: Uint8Array;
}

/** One reduced image: the whole picture, or one Adam7 pass. */
interface Pass {
  /** The Adam7 pass number; 0 without interlacing. */
  readonly index: number;
  readonly width: number;
  readonly height: number;
  /** Bytes in one scanline without its filter byte. */
  readonly stride: number;
}

/** The scanline layout the header implies, and its inflated size in bytes. */
export function pngLayout(
  png: Pick<PngChunks, 'width' | 'height' | 'depth' | 'colourType' | 'interlaced'>
): {
  readonly passes: readonly Pass[];
  readonly bits: number;
  readonly size: number;
  readonly pixelBytes: number;
} {
  const bits = CHANNELS[png.colourType as 0]! * png.depth;
  const stride = (width: number) => Math.ceil((width * bits) / 8);
  const passes: Pass[] = [];
  if (!png.interlaced) {
    const { width, height } = png;
    passes.push({ index: 0, width, height, stride: stride(width) });
  } else
    for (let pass = 0; pass < 7; pass += 1) {
      const width = Math.ceil(Math.max(0, png.width - PASS_X[pass]!) / STEP_X[pass]!);
      const height = Math.ceil(Math.max(0, png.height - PASS_Y[pass]!) / STEP_Y[pass]!);
      // An empty pass has no scanlines and no filter bytes.
      if (width > 0 && height > 0)
        passes.push({ index: pass, width, height, stride: stride(width) });
    }
  // Width and height are at most 2^16, so each term is exact.
  const size = passes.reduce((sum, pass) => sum + pass.height * (pass.stride + 1), 0);
  return { passes, bits, size, pixelBytes: Math.max(1, bits >> 3) };
}

/**
 * Read the PNG chunks the PDF image paths need. Throws `PngDataError` for a bad signature or
 * header, a chunk past the end of the data, an invalid palette, or missing image data.
 */
export function readPngChunks(bytes: Uint8Array): PngChunks {
  if (bytes.length < 8 + 25 || SIGNATURE.some((value, at) => bytes[at] !== value))
    throw new PngDataError('no PNG signature');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) =>
    String.fromCharCode(bytes[at]!, bytes[at + 1]!, bytes[at + 2]!, bytes[at + 3]!);
  if (view.getUint32(8) !== 13 || tag(12) !== 'IHDR') throw new PngDataError('no header');
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  const depth = bytes[24]!;
  const colourType = bytes[25]!;
  if (!(width > 0 && height > 0)) throw new PngDataError('bad size');
  if (width > MAX_DIMENSION || height > MAX_DIMENSION) throw new PngDataError('too large');
  if (!DEPTHS[colourType]?.includes(depth)) throw new PngDataError('bad bit depth');
  if (bytes[26] !== 0 || bytes[27] !== 0 || bytes[28]! > 1)
    throw new PngDataError('unknown method');
  const interlaced = bytes[28] === 1;
  if (width * height > MAX_PIXELS) throw new PngDataError('too many pixels');
  // An interlaced picture is also laid out without interlacing when it is flattened.
  for (const layout of [interlaced, false])
    if (
      pngLayout({ width, height, depth, colourType, interlaced: layout }).size > MAX_DECODED_BYTES
    )
      throw new PngDataError('too much image data');
  const parts: Uint8Array[] = [];
  let total = 0;
  let palette: Uint8Array | undefined;
  let trns: Uint8Array | undefined;
  for (let at = 8 + 25; at + 12 <= bytes.length;) {
    const length = view.getUint32(at);
    if (length > bytes.length - at - 12) throw new PngDataError('chunk past the end');
    const type = tag(at + 4);
    const body = bytes.subarray(at + 8, at + 8 + length);
    if (type === 'IDAT') {
      parts.push(body);
      total += length;
    } else if (type === 'PLTE' && colourType === 3 && !palette && total === 0) {
      // Only a palette picture uses its PLTE chunk. For other colour types it is optional and
      // only suggests colours, so it is not read.
      if (length === 0 || length % 3 !== 0 || length > 768) throw new PngDataError('bad palette');
      palette = body;
    } else if (type === 'tRNS' && !trns && total === 0) {
      trns = body;
    } else if (type === 'IEND') break;
    at += 12 + length;
  }
  if (total === 0) throw new PngDataError('no image data');
  if (colourType === 3 && !palette) throw new PngDataError('no palette');
  // A tRNS chunk of the wrong length is ignored, as is one on a type with an alpha channel.
  const trnsLength = colourType === 0 ? 2 : colourType === 2 ? 6 : colourType === 3 ? 256 : 0;
  if (trns && !(colourType === 3 ? trns.length <= trnsLength : trns.length === trnsLength))
    trns = undefined;
  let data = parts[0]!;
  if (parts.length > 1) {
    data = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
      data.set(part, offset);
      offset += part.length;
    }
  }
  return {
    width,
    height,
    depth,
    colourType,
    interlaced,
    plain: !interlaced,
    transparency: trns !== undefined && trns.length > 0,
    palette,
    trns: trns !== undefined && trns.length > 0 ? trns : undefined,
    data,
  };
}

/** The scanline buffer, shared by the inflate runs of one picture. */
interface Scanlines {
  /** `size` bytes, made at the first output; null while no run has written anything. */
  rows: Uint8Array | null;
}

/** The stream inflates past the size the header implies. Never retried. */
class TooLong extends Error {}

/** The zlib codes of a stream whose data is not sound. Other codes, such as `Z_MEM_ERROR`, are not. */
const ZLIB_DATA_CODES: ReadonlySet<unknown> = new Set([
  'Z_DATA_ERROR',
  'Z_BUF_ERROR',
  'Z_NEED_DICT',
]);

function isDataError(error: unknown): boolean {
  return ZLIB_DATA_CODES.has((error as { code?: unknown } | null)?.code);
}

/**
 * Inflate `data` off the main thread into `target.rows`. A stream that writes nothing costs no
 * buffer. A later run writes the same buffer again from the start, and the rest stays zero.
 * Resolves with the bytes written and the bytes of `data` the stream used.
 *
 * Every error, also one thrown in a stream listener such as a failed allocation, rejects the
 * promise and destroys the stream. None escapes as an uncaught exception.
 */
function inflateInto(
  data: Uint8Array,
  raw: boolean,
  size: number,
  target: Scanlines
): Promise<{ readonly length: number; readonly consumed: number }> {
  return new Promise((resolve, reject) => {
    const stream = (raw ? createInflateRaw : createInflate)({ chunkSize: INFLATE_CHUNK });
    const reused = target.rows !== null;
    let length = 0;
    let settled = false;
    const fail = (error: unknown): void => {
      if (settled) return;
      settled = true;
      stream.destroy();
      reject(error);
    };
    /** Runs a listener body; a throw rejects the promise. */
    const guard =
      <A extends unknown[]>(body: (...args: A) => void) =>
      (...args: A): void => {
        if (settled) return;
        try {
          body(...args);
        } catch (error) {
          fail(error);
        }
      };
    stream.on(
      'data',
      guard((part: Uint8Array) => {
        if (part.length > size - length) return fail(new TooLong());
        target.rows ??= allocateRows(size);
        target.rows.set(part, length);
        length += part.length;
      })
    );
    stream.on('error', fail);
    stream.on(
      'end',
      guard(() => {
        if (reused) target.rows!.fill(0, length);
        settled = true;
        resolve({ length, consumed: stream.bytesWritten });
      })
    );
    try {
      stream.end(data);
    } catch (error) {
      fail(error);
    }
  });
}

/** Makes the scanline buffer. Tests replace it to inject an allocation failure. */
let allocateRows = (size: number): Uint8Array => new Uint8Array(size);

/** Test seam: replace the scanline allocation, or restore it with no argument. */
export function setRowAllocatorForTests(allocate?: (size: number) => Uint8Array): void {
  allocateRows = allocate ?? ((size) => new Uint8Array(size));
}

/**
 * Inflate the image data. A complete deflate stream whose zlib checksum is wrong or missing
 * still inflates: common decoders show such a picture. A stream that stops inside a block, or
 * that inflates past `size`, is refused with `PngDataError`. Any other failure, such as a
 * failed allocation, rejects with its own error, so a caller does not take it for bad data.
 * Returns the inflated bytes and the part of `data` that can go into the PDF as it is, or null.
 */
async function inflateRows(
  data: Uint8Array,
  size: number
): Promise<{ rows: Uint8Array | null; length: number; stream: Uint8Array | null }> {
  const target: Scanlines = { rows: null };
  try {
    const { length, consumed } = await inflateInto(data, false, size, target);
    // Only the bytes the stream used: trailing bytes or a second stream never reach the PDF.
    const stream = length === size ? data.subarray(0, consumed) : null;
    return { rows: target.rows, length, stream };
  } catch (error) {
    if (error instanceof TooLong) throw new PngDataError('image data inflates past its size');
    if (!isDataError(error)) throw error;
    // Deflate method, no preset dictionary.
    if (data.length < 3 || (data[0]! & 0x0f) !== 8 || (data[1]! & 0x20) !== 0)
      throw new PngDataError('image data does not inflate');
  }
  try {
    const { length } = await inflateInto(data.subarray(2), true, size, target);
    return { rows: target.rows, length, stream: null };
  } catch (error) {
    if (error instanceof TooLong) throw new PngDataError('image data inflates past its size');
    if (!isDataError(error)) throw error;
    throw new PngDataError('image data does not inflate');
  }
}

/**
 * Read the chunks and inflate the image data off the main thread. Throws `PngDataError` when
 * the data stops inside the compressed stream, inflates past the size the header implies, has
 * no whole scanline, or a scanline has a filter type PNG does not define.
 *
 * A complete stream that ends before the last scanline keeps its rows, and the missing bytes
 * read as zero, as common decoders show it. That picture costs as much as a valid PNG of the
 * same size whose data compresses well, and the caps bound both.
 */
export async function readValidPng(
  bytes: Uint8Array,
  pace: PngPace = new PngPace()
): Promise<ValidPng> {
  const png = readPngChunks(bytes);
  const { passes, size } = pngLayout(png);
  const { rows, length, stream } = await inflateRows(png.data, size);
  // At least one whole scanline, so that empty image data is not a picture.
  if (!rows || length < passes[0]!.stride + 1)
    throw new PngDataError('image data has no whole scanline');
  let at = 0;
  for (const pass of passes)
    for (let row = 0; row < pass.height; row += 1, at += pass.stride + 1) {
      if (rows[at]! > 4) throw new PngDataError('unknown filter type');
      if (pace.due(pass.stride + 1)) await pace.pause();
    }
  return { ...png, data: stream, rows };
}

/**
 * Undo the filter of one scanline in place. `start` is its first sample; `above` is the first
 * sample of the scanline above, or -1 for the first scanline.
 */
function unfilterRow(
  rows: Uint8Array,
  start: number,
  above: number,
  stride: number,
  pixelBytes: number
): void {
  const filter = rows[start - 1]!;
  const end = start + stride;
  if (filter === 0) return;
  if (filter === 1 || (filter === 4 && above < 0)) {
    // Without a scanline above, the Paeth predictor is the left sample.
    for (let at = start + pixelBytes; at < end; at += 1)
      rows[at] = (rows[at]! + rows[at - pixelBytes]!) & 0xff;
  } else if (filter === 2) {
    if (above < 0) return;
    for (let at = start, up = above; at < end; at += 1, up += 1)
      rows[at] = (rows[at]! + rows[up]!) & 0xff;
  } else if (filter === 3) {
    for (let index = 0; index < stride; index += 1) {
      const left = index >= pixelBytes ? rows[start + index - pixelBytes]! : 0;
      const up = above >= 0 ? rows[above + index]! : 0;
      rows[start + index] = (rows[start + index]! + ((left + up) >> 1)) & 0xff;
    }
  } else {
    for (let index = 0; index < stride; index += 1) {
      const up = rows[above + index]!;
      let predicted = up;
      if (index >= pixelBytes) {
        const left = rows[start + index - pixelBytes]!;
        const upLeft = rows[above + index - pixelBytes]!;
        const byLeft = Math.abs(up - upLeft);
        const byUp = Math.abs(left - upLeft);
        const byUpLeft = Math.abs(left + up - 2 * upLeft);
        predicted = byLeft <= byUp && byLeft <= byUpLeft ? left : byUp <= byUpLeft ? up : upLeft;
      }
      rows[start + index] = (rows[start + index]! + predicted) & 0xff;
    }
  }
}

/** Undo the PNG scanline filters of a non-interlaced image in place. The filter bytes stay. */
export async function unfilter(
  rows: Uint8Array,
  height: number,
  stride: number,
  pixelBytes: number,
  pace: PngPace = new PngPace()
): Promise<void> {
  for (let row = 0; row < height; row += 1) {
    const start = row * (stride + 1) + 1;
    unfilterRow(rows, start, row > 0 ? start - stride - 1 : -1, stride, pixelBytes);
    if (pace.due(stride + 1)) await pace.pause();
  }
}

/**
 * The scanlines of an interlaced PNG as one image without interlacing, every row unfiltered
 * with filter type 0. `data` is null: no compressed stream holds these scanlines.
 */
export async function deinterlace(png: ValidPng, pace: PngPace = new PngPace()): Promise<ValidPng> {
  const { passes, bits, pixelBytes } = pngLayout(png);
  const flat = { ...png, interlaced: false, plain: true, data: null };
  const stride = pngLayout(flat).passes[0]!.stride;
  const rows = new Uint8Array(png.height * (stride + 1));
  const mask = (1 << bits) - 1;
  let at = 0;
  for (const pass of passes) {
    const size = pass.height * (pass.stride + 1);
    const source = png.rows.subarray(at, at + size);
    await unfilter(source, pass.height, pass.stride, pixelBytes, pace);
    at += size;
    const originX = PASS_X[pass.index]!;
    const stepX = STEP_X[pass.index]!;
    for (let y = 0; y < pass.height; y += 1) {
      const from = y * (pass.stride + 1) + 1;
      const to = (PASS_Y[pass.index]! + y * STEP_Y[pass.index]!) * (stride + 1) + 1;
      if (bits >= 8) {
        for (let x = 0; x < pass.width; x += 1) {
          const source0 = from + x * pixelBytes;
          const target0 = to + (originX + x * stepX) * pixelBytes;
          for (let byte = 0; byte < pixelBytes; byte += 1)
            rows[target0 + byte] = source[source0 + byte]!;
        }
      } else {
        for (let x = 0; x < pass.width; x += 1) {
          const bit = x * bits;
          const value = (source[from + (bit >> 3)]! >> (8 - bits - (bit & 7))) & mask;
          const target = (originX + x * stepX) * bits;
          rows[to + (target >> 3)]! |= value << (8 - bits - (target & 7));
        }
      }
      if (pace.due(pass.width * pixelBytes)) await pace.pause();
    }
  }
  return { ...flat, rows };
}
