// The TIFF decoder walks directory chains with no visited set and loops over file-supplied
// value counts, so `decodeTiffFrame` hands it a copy confined to the first directory.

import { describe, expect, test } from 'bun:test';
import { zlibSync } from 'fflate';
import { decodeTiffFrame } from '../tiff-frame.ts';
import { resolveImageResourceLimits } from '../../runtime/limits.ts';
import {
  baselineRgbTiff,
  buildTiff,
  TIFF_FIELD_LONG,
  TIFF_FIELD_SHORT,
} from '../../__tests__/tiff-test-bytes.ts';

const LIMITS = resolveImageResourceLimits();

/** The header's first-directory offset, and the offset of that directory's next pointer. */
function directoryPointers(bytes: Uint8Array): { directoryAt: number; nextAt: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const directoryAt = view.getUint32(4, true);
  return { directoryAt, nextAt: directoryAt + 2 + view.getUint16(directoryAt, true) * 12 };
}

describe('decodeTiffFrame directory confinement', () => {
  test('a 26-byte directory whose next pointer names itself returns promptly', async () => {
    const bytes = new Uint8Array(26);
    const view = new DataView(bytes.buffer);
    bytes.set([0x49, 0x49], 0);
    view.setUint16(2, 42, true);
    view.setUint32(4, 8, true);
    view.setUint16(8, 1, true);
    view.setUint16(10, 256, true);
    view.setUint16(12, TIFF_FIELD_LONG, true);
    view.setUint32(14, 1, true);
    view.setUint32(18, 8, true);
    view.setUint32(22, 8, true);
    expect(await decodeTiffFrame(bytes, LIMITS)).toBeNull();
    // The caller's bytes are not rewritten.
    expect(view.getUint32(22, true)).toBe(8);
  });

  test('a decodable first page still decodes when its next pointer loops back', async () => {
    const bytes = baselineRgbTiff(16, 8);
    const { directoryAt, nextAt } = directoryPointers(bytes);
    new DataView(bytes.buffer).setUint32(nextAt, directoryAt, true);
    const frame = await decodeTiffFrame(bytes, LIMITS);
    expect(frame?.pixelWidth).toBe(16);
    expect(frame?.pixelHeight).toBe(8);
    expect(frame?.rgba.length).toBe(16 * 8 * 4);
  });

  test('a nested directory tag that points at its own directory is not followed', async () => {
    const plain = buildTiff({ entries: [] });
    const directoryAt = directoryPointers(plain).directoryAt;
    const bytes = buildTiff({
      entries: [
        { tag: 256, fieldType: TIFF_FIELD_LONG, count: 1, value: 8 },
        { tag: 257, fieldType: TIFF_FIELD_LONG, count: 1, value: 8 },
        { tag: 330, fieldType: TIFF_FIELD_LONG, count: 1, value: directoryAt },
      ],
    });
    // The extent has no strips, so the decode itself throws; it must not recurse forever.
    await decodeTiffFrame(bytes, LIMITS).then(
      (frame) => expect(frame).toBeNull(),
      (error: unknown) => expect(error).not.toBeInstanceOf(RangeError)
    );
  });

  test('a value count far past the end of the bytes is not looped over', async () => {
    const bytes = buildTiff({
      entries: [
        { tag: 256, fieldType: TIFF_FIELD_LONG, count: 1, value: 8 },
        { tag: 257, fieldType: TIFF_FIELD_LONG, count: 1, value: 8 },
        { tag: 258, fieldType: TIFF_FIELD_SHORT, count: 0xffffffff, value: 8 },
      ],
    });
    expect(await decodeTiffFrame(bytes, LIMITS).catch(() => null)).toBeNull();
  });

  test.each([
    ['a directory offset past the end', buildTiff({ entries: [], directoryOffset: 4096 })],
    ['a directory offset inside the header', buildTiff({ entries: [], directoryOffset: 2 })],
    ['an entry count past the end', buildTiff({ entries: [], entryCount: 400 })],
    ['a big-format magic', buildTiff({ entries: [], magic: 43 })],
    ['an unknown byte order', buildTiff({ entries: [], byteOrderMark: 'XX' })],
  ])('%s is refused', async (_name, bytes) => {
    expect(await decodeTiffFrame(bytes, LIMITS)).toBeNull();
  });
});

test('a big-endian file decodes through the confinement', async () => {
  const { default: UTIF } = (await import('utif2')) as unknown as {
    default: { encodeImage(rgba: Uint8Array, width: number, height: number): ArrayBuffer };
  };
  const bytes = new Uint8Array(UTIF.encodeImage(new Uint8Array(3 * 2 * 4).fill(200), 3, 2));
  expect(String.fromCharCode(bytes[0]!, bytes[1]!)).toBe('MM');
  const frame = await decodeTiffFrame(bytes, LIMITS);
  expect(frame?.pixelWidth).toBe(3);
  expect(frame?.pixelHeight).toBe(2);
});

describe('decodeTiffFrame bounds the buffers the decoder sizes from the file', () => {
  /** A strip TIFF with the given extent and sample layout, and optional extra entries. */
  function sampled(
    width: number,
    height: number,
    bitsPerSample: number,
    samplesPerPixel: number,
    extra: Parameters<typeof buildTiff>[0]['entries'] = []
  ): Uint8Array {
    return buildTiff({
      pixels: new Uint8Array(16),
      entries: [
        { tag: 256, fieldType: TIFF_FIELD_LONG, count: 1, value: width },
        { tag: 257, fieldType: TIFF_FIELD_LONG, count: 1, value: height },
        { tag: 258, fieldType: TIFF_FIELD_SHORT, count: 1, value: bitsPerSample },
        { tag: 259, fieldType: TIFF_FIELD_SHORT, count: 1, value: 1 },
        { tag: 262, fieldType: TIFF_FIELD_SHORT, count: 1, value: 1 },
        { tag: 273, fieldType: TIFF_FIELD_LONG, count: 1, value: 8 },
        { tag: 277, fieldType: TIFF_FIELD_SHORT, count: 1, value: samplesPerPixel },
        { tag: 279, fieldType: TIFF_FIELD_LONG, count: 1, value: 16 },
        ...extra,
      ],
    });
  }

  test('a 1 × 1 image that claims 65535 samples of 65535 bits is refused before decoding', async () => {
    expect(await decodeTiffFrame(sampled(1, 1, 65535, 65535), LIMITS)).toBeNull();
  });

  test('more than 32 bits per sample or 8 samples per pixel is refused', async () => {
    expect(await decodeTiffFrame(sampled(2, 2, 64, 1), LIMITS)).toBeNull();
    expect(await decodeTiffFrame(sampled(2, 2, 8, 9), LIMITS)).toBeNull();
  });

  test('bits per pixel count toward the decoded size limit', async () => {
    // 4 × 1 RGBA pixels pass the extent check (16 bytes) but 32-bit samples need 64.
    const tight = resolveImageResourceLimits({ maxDecodedBytes: 32 });
    expect(await decodeTiffFrame(sampled(4, 1, 32, 4), tight)).toBeNull();
  });

  test('a tile larger than the limits is refused', async () => {
    const tiled = sampled(2, 2, 8, 1, [
      { tag: 322, fieldType: TIFF_FIELD_LONG, count: 1, value: LIMITS.maxDimension + 1 },
      { tag: 323, fieldType: TIFF_FIELD_LONG, count: 1, value: 16 },
    ]);
    expect(await decodeTiffFrame(tiled, LIMITS)).toBeNull();
  });

  test('an ordinary 8-bit grey strip still decodes', async () => {
    const frame = await decodeTiffFrame(sampled(4, 4, 8, 1), LIMITS);
    expect(frame?.pixelWidth).toBe(4);
  });
});

/** LONG values as little-endian bytes, for an external tag value. */
function longs(values: number[]): Uint8Array {
  const bytes = new Uint8Array(values.length * 4);
  const view = new DataView(bytes.buffer);
  values.forEach((value, index) => view.setUint32(index * 4, value, true));
  return bytes;
}

describe('decodeTiffFrame inflates deflate strips within the strip size', () => {
  /** An 8-bit grey TIFF whose one strip holds `strip`, zlib-compressed, with compression 8. */
  function deflateGrey(
    width: number,
    height: number,
    strip: Uint8Array,
    predictor = 1
  ): Uint8Array {
    const pixels = zlibSync(strip);
    return buildTiff({
      pixels,
      entries: [
        { tag: 256, fieldType: TIFF_FIELD_LONG, count: 1, value: width },
        { tag: 257, fieldType: TIFF_FIELD_LONG, count: 1, value: height },
        { tag: 258, fieldType: TIFF_FIELD_SHORT, count: 1, value: 8 },
        { tag: 259, fieldType: TIFF_FIELD_SHORT, count: 1, value: 8 },
        { tag: 262, fieldType: TIFF_FIELD_SHORT, count: 1, value: 1 },
        { tag: 273, fieldType: TIFF_FIELD_LONG, count: 1, value: 8 },
        { tag: 277, fieldType: TIFF_FIELD_SHORT, count: 1, value: 1 },
        { tag: 278, fieldType: TIFF_FIELD_LONG, count: 1, value: height },
        { tag: 279, fieldType: TIFF_FIELD_LONG, count: 1, value: pixels.length },
        { tag: 317, fieldType: TIFF_FIELD_SHORT, count: 1, value: predictor },
      ],
    });
  }

  test('a deflate strip decodes to its pixels', async () => {
    const grey = Uint8Array.from({ length: 16 }, (_, index) => index * 16);
    const frame = await decodeTiffFrame(deflateGrey(4, 4, grey), LIMITS);
    expect(frame?.pixelWidth).toBe(4);
    expect([...frame!.rgba.filter((_, index) => index % 4 === 0)]).toEqual([...grey]);
  });

  test('the horizontal predictor still applies after the bounded inflate', async () => {
    // Each row stores its first value, then differences of 10.
    const differences = Uint8Array.from({ length: 16 }, (_, index) => (index % 4 === 0 ? 5 : 10));
    const frame = await decodeTiffFrame(deflateGrey(4, 4, differences, 2), LIMITS);
    expect([...frame!.rgba.subarray(0, 16).filter((_, index) => index % 4 === 0)]).toEqual([
      5, 15, 25, 35,
    ]);
  });

  test('a strip that inflates past its size stops at the image end', async () => {
    // 16 × 16 pixels need 256 bytes; this strip inflates to 64 MiB.
    const bomb = deflateGrey(16, 16, new Uint8Array(64 * 1024 * 1024).fill(7));
    const before = process.memoryUsage().rss;
    const started = performance.now();
    const frame = await decodeTiffFrame(bomb, LIMITS);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(process.memoryUsage().rss - before).toBeLessThan(32 * 1024 * 1024);
    expect(frame?.rgba[0]).toBe(7);
  });

  test('a last strip padded to full height still decodes', async () => {
    // 4 × 3 pixels in strips of 2 rows: the last strip carries 2 rows, only 1 belongs to the image.
    const rows = (values: number[]) => Uint8Array.from(values.flatMap((v) => [v, v, v, v]));
    const first = zlibSync(rows([10, 20]));
    const last = zlibSync(rows([30, 40]));
    const pixels = new Uint8Array(first.length + last.length);
    pixels.set(first);
    pixels.set(last, first.length);
    const bytes = buildTiff({
      pixels,
      entries: [
        { tag: 256, fieldType: TIFF_FIELD_LONG, count: 1, value: 4 },
        { tag: 257, fieldType: TIFF_FIELD_LONG, count: 1, value: 3 },
        { tag: 258, fieldType: TIFF_FIELD_SHORT, count: 1, value: 8 },
        { tag: 259, fieldType: TIFF_FIELD_SHORT, count: 1, value: 8 },
        { tag: 262, fieldType: TIFF_FIELD_SHORT, count: 1, value: 1 },
        {
          tag: 273,
          fieldType: TIFF_FIELD_LONG,
          count: 2,
          value: { external: longs([8, 8 + first.length]) },
        },
        { tag: 277, fieldType: TIFF_FIELD_SHORT, count: 1, value: 1 },
        { tag: 278, fieldType: TIFF_FIELD_LONG, count: 1, value: 2 },
        {
          tag: 279,
          fieldType: TIFF_FIELD_LONG,
          count: 2,
          value: { external: longs([first.length, last.length]) },
        },
      ],
    });
    const frame = await decodeTiffFrame(bytes, LIMITS);
    const firstColumn = [0, 1, 2].map((row) => frame?.rgba[row * 16]);
    expect(firstColumn).toEqual([10, 20, 30]);
  });
});
