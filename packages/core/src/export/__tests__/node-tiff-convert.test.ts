// The server image port converts a TIFF picture to PNG, so an export draws it.

import { describe, expect, test } from 'bun:test';
import { unzlibSync } from 'fflate';
import { createNodeImageDecodePort } from '../node-image-decode-port.ts';
import { encodeRgbaPng } from '../../store/package/raster-png.ts';
import { sniffImageMime, validatePngHeader } from '../../store/package/image-resources.ts';
import { resolveImageResourceLimits } from '../../store/runtime/limits.ts';
import { baselineRgbTiff } from '../../store/__tests__/tiff-test-bytes.ts';

const LIMITS = resolveImageResourceLimits();

/** The IHDR depth and colour type, and the inflated scanlines. */
function pngParts(png: Uint8Array): { depth: number; colour: number; raw: Uint8Array } {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const idatLength = view.getUint32(33);
  return {
    depth: png[24]!,
    colour: png[25]!,
    raw: unzlibSync(png.subarray(41, 41 + idatLength)),
  };
}

describe('server TIFF conversion', () => {
  test('a TIFF converts to a PNG of the same extent', async () => {
    const port = createNodeImageDecodePort();
    const converted = await port.convertPreserved!(baselineRgbTiff(96, 64), 'image/tiff', LIMITS);
    expect(converted?.mime).toBe('image/png');
    expect(sniffImageMime(converted!.bytes)).toBe('image/png');
    expect(validatePngHeader(converted!.bytes)).toMatchObject({ pixelWidth: 96, pixelHeight: 64 });
  });

  test('metafiles are left to the caller', async () => {
    const port = createNodeImageDecodePort();
    expect(await port.convertPreserved!(new Uint8Array(64), 'image/x-emf', LIMITS)).toBeNull();
  });

  test('a caller converter replaces the built-in one', async () => {
    const port = createNodeImageDecodePort({ convertPreserved: async () => null });
    expect(await port.convertPreserved!(baselineRgbTiff(8, 8), 'image/tiff', LIMITS)).toBeNull();
  });
});

describe('RGBA to PNG', () => {
  test('black and white pixels encode as 1-bit grey', () => {
    // A 10 × 1 row: white, black, then white.
    const rgba = new Uint8Array(40).fill(255);
    rgba.fill(0, 4, 7);
    const { depth, colour, raw } = pngParts(encodeRgbaPng(rgba, 10, 1));
    expect([depth, colour]).toEqual([1, 0]);
    expect([...raw]).toEqual([0, 0b10111111, 0b11000000]);
  });

  test('opaque grey pixels encode as 8-bit grey', () => {
    const rgba = new Uint8Array([128, 128, 128, 255, 255, 255, 255, 255]);
    const { depth, colour, raw } = pngParts(encodeRgbaPng(rgba, 2, 1));
    expect([depth, colour]).toEqual([8, 0]);
    expect([...raw]).toEqual([0, 128, 255]);
  });

  test('transparency keeps RGBA', () => {
    const rgba = new Uint8Array([255, 0, 0, 255, 0, 0, 0, 0]);
    const { depth, colour } = pngParts(encodeRgbaPng(rgba, 2, 1));
    expect([depth, colour]).toEqual([8, 6]);
  });

  test('opaque colour encodes as 8-bit RGB', () => {
    const rgba = new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255]);
    const { depth, colour } = pngParts(encodeRgbaPng(rgba, 2, 1));
    expect([depth, colour]).toEqual([8, 2]);
  });

  test.each([
    ['RGBA', 4, (index: number) => (index % 4 === 3 ? (index * 7) & 0xff : (index * 31) & 0xff)],
    ['RGB', 3, (index: number) => (index % 4 === 3 ? 255 : (index * 31 + (index >> 6)) & 0xff)],
    ['grey', 1, (index: number) => (index % 4 === 3 ? 255 : ((index >> 2) * 13) & 0xff)],
  ])('filtered %s rows decode back to the same pixels', (_name, channels, value) => {
    const width = 37;
    const height = 23;
    const rgba = Uint8Array.from({ length: width * height * 4 }, (_, index) => value(index));
    const { raw } = pngParts(encodeRgbaPng(rgba, width, height));
    const decoded = unfilter(raw, width * channels, height, channels);
    for (let pixel = 0; pixel < width * height; pixel += 1) {
      for (let channel = 0; channel < 4; channel += 1) {
        const expected = rgba[pixel * 4 + channel]!;
        const actual =
          channels === 4
            ? decoded[pixel * 4 + channel]
            : channel === 3
              ? 255
              : decoded[pixel * channels + (channels === 3 ? channel : 0)];
        if (actual !== expected) throw new Error(`pixel ${pixel} channel ${channel} differs`);
      }
    }
    // A smooth image picks predicting filters, not filter 0 on every row.
    const types = Array.from({ length: height }, (_, row) => raw[row * (width * channels + 1)]!);
    expect(types.some((type) => type !== 0)).toBe(true);
  });
});

/** Reverse PNG row filters 0–4, as a decoder does. */
function unfilter(raw: Uint8Array, stride: number, height: number, bpp: number): Uint8Array {
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y += 1) {
    const type = raw[y * (stride + 1)]!;
    for (let x = 0; x < stride; x += 1) {
      const filtered = raw[y * (stride + 1) + 1 + x]!;
      const left = x >= bpp ? out[y * stride + x - bpp]! : 0;
      const up = y > 0 ? out[(y - 1) * stride + x]! : 0;
      const upLeft = x >= bpp && y > 0 ? out[(y - 1) * stride + x - bpp]! : 0;
      const estimate = left + up - upLeft;
      const [pa, pb, pc] = [estimate - left, estimate - up, estimate - upLeft].map(Math.abs);
      const paeth = pa! <= pb! && pa! <= pc! ? left : pb! <= pc! ? up : upLeft;
      const predicted = [0, left, up, (left + up) >> 1, paeth][type]!;
      out[y * stride + x] = (filtered + predicted) & 0xff;
    }
  }
  return out;
}
