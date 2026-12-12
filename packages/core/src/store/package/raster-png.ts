// RGBA pixels as PNG bytes without a canvas, for the server image port and for TIFF pictures
// that the editor converts on insert. A frame that is only black and white encodes as 1-bit
// grey, an opaque grey one as 8-bit grey, and an opaque colour one as 8-bit RGB, with adaptive
// row filters, so a scanned page stays small.

import { zlibSync } from 'fflate';

let crcTable: Uint32Array | null = null;

function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let index = 0; index < 4; index += 1) out[4 + index] = type.charCodeAt(index);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

type PixelForm = 'bilevel' | 'grey' | 'rgb' | 'rgba';

/** The smallest PNG form that holds the frame exactly. */
function pixelForm(rgba: Uint8Array): PixelForm {
  let bilevel = true;
  let grey = true;
  for (let at = 0; at < rgba.length; at += 4) {
    if (rgba[at + 3] !== 255) return 'rgba';
    const r = rgba[at]!;
    if (grey && (rgba[at + 1] !== r || rgba[at + 2] !== r)) grey = false;
    if (bilevel && r !== 0 && r !== 255) bilevel = false;
  }
  if (!grey) return 'rgb';
  return bilevel ? 'bilevel' : 'grey';
}

/** Bytes per pixel of each 8-bit form, which the row filters step by. */
const BYTES_PER_PIXEL: Readonly<Record<Exclude<PixelForm, 'bilevel'>, number>> = {
  grey: 1,
  rgb: 3,
  rgba: 4,
};

/** The Paeth predictor of PNG filter type 4. */
function paeth(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft;
  const toLeft = Math.abs(estimate - left);
  const toUp = Math.abs(estimate - up);
  const toUpLeft = Math.abs(estimate - upLeft);
  if (toLeft <= toUp && toLeft <= toUpLeft) return left;
  return toUp <= toUpLeft ? up : upLeft;
}

/**
 * Filter each row in place with the PNG filter (0–4) whose output has the smallest sum of
 * absolute signed bytes, the usual heuristic for a smaller deflate stream. `raw` holds rows of
 * `stride` bytes, each after a filter-type byte that is still 0.
 */
function filterRows(raw: Uint8Array, stride: number, height: number, bpp: number): void {
  const current = new Uint8Array(stride);
  const previous = new Uint8Array(stride);
  const candidate = new Uint8Array(stride);
  const best = new Uint8Array(stride);
  for (let y = 0; y < height; y += 1) {
    const at = y * (stride + 1);
    current.set(raw.subarray(at + 1, at + 1 + stride));
    let bestType = 0;
    let bestCost = Infinity;
    for (let type = 0; type <= 4; type += 1) {
      let cost = 0;
      for (let x = 0; x < stride; x += 1) {
        const left = x >= bpp ? current[x - bpp]! : 0;
        const up = previous[x]!;
        const upLeft = x >= bpp ? previous[x - bpp]! : 0;
        const predicted =
          type === 0
            ? 0
            : type === 1
              ? left
              : type === 2
                ? up
                : type === 3
                  ? (left + up) >> 1
                  : paeth(left, up, upLeft);
        const value = (current[x]! - predicted) & 0xff;
        candidate[x] = value;
        cost += value < 128 ? value : 256 - value;
        if (cost >= bestCost) break;
      }
      if (cost < bestCost) {
        bestCost = cost;
        bestType = type;
        best.set(candidate);
      }
    }
    raw[at] = bestType;
    raw.set(best, at + 1);
    previous.set(current);
  }
}

/**
 * Scanlines of the frame in its smallest form, with the PNG bit depth and colour type. 8-bit
 * rows carry an adaptive filter; 1-bit rows stay unfiltered.
 */
function scanlines(
  rgba: Uint8Array,
  width: number,
  height: number,
  form: PixelForm
): { raw: Uint8Array; depth: number; colour: number } {
  const bpp = form === 'bilevel' ? 0 : BYTES_PER_PIXEL[form];
  const stride = form === 'bilevel' ? Math.ceil(width / 8) : width * bpp;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (stride + 1) + 1;
    const source = y * width * 4;
    if (form === 'rgba') {
      raw.set(rgba.subarray(source, source + width * 4), row);
    } else if (form === 'rgb') {
      for (let x = 0; x < width; x += 1) {
        raw[row + x * 3] = rgba[source + x * 4]!;
        raw[row + x * 3 + 1] = rgba[source + x * 4 + 1]!;
        raw[row + x * 3 + 2] = rgba[source + x * 4 + 2]!;
      }
    } else if (form === 'grey') {
      for (let x = 0; x < width; x += 1) raw[row + x] = rgba[source + x * 4]!;
    } else {
      for (let x = 0; x < width; x += 1) {
        if (rgba[source + x * 4] === 255) raw[row + (x >> 3)]! |= 0x80 >> (x & 7);
      }
    }
  }
  if (form === 'bilevel') return { raw, depth: 1, colour: 0 };
  filterRows(raw, stride, height, bpp);
  return { raw, depth: 8, colour: form === 'grey' ? 0 : form === 'rgb' ? 2 : 6 };
}

/** Pixel density in dots per inch, for the PNG `pHYs` chunk. */
export interface RasterDensity {
  readonly dpiX: number;
  readonly dpiY: number;
}

/** A `pHYs` chunk in pixels per metre, the only unit PNG defines. */
function densityChunk(density: RasterDensity): Uint8Array {
  const data = new Uint8Array(9);
  const view = new DataView(data.buffer);
  view.setUint32(0, Math.round(density.dpiX / 0.0254));
  view.setUint32(4, Math.round(density.dpiY / 0.0254));
  data[8] = 1;
  return chunk('pHYs', data);
}

/**
 * Encode `width` × `height` RGBA pixels as a PNG. With `density`, a `pHYs` chunk before the
 * image data records it, so the picture keeps its physical size.
 */
export function encodeRgbaPng(
  rgba: Uint8Array,
  width: number,
  height: number,
  density?: RasterDensity
): Uint8Array {
  const { raw, depth, colour } = scanlines(rgba, width, height, pixelForm(rgba));
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = depth;
  header[9] = colour;
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    ...(density ? [densityChunk(density)] : []),
    chunk('IDAT', zlibSync(raw, { level: 6 })),
    chunk('IEND', new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
