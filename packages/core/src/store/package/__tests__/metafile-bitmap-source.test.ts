// An EMF bitmap record's source rectangle is clamped to its bitmap before a converter draws it.

import { describe, expect, test } from 'bun:test';
import { clampMetafileBitmapSources } from '../metafile-bitmap-source.ts';

interface Source {
  readonly x: number;
  readonly y: number;
  readonly cx: number;
  readonly cy: number;
}

/** A minimal EMF: header, one `EMR_STRETCHDIBITS` over a `width`×`height` 24-bit DIB, EOF. */
function emf(width: number, height: number, source: Source, headerSize = 40): Uint8Array {
  const stride = Math.ceil((width * 3) / 4) * 4;
  const bitsSize = stride * Math.abs(height);
  const recordSize = 80 + headerSize + bitsSize;
  const total = 108 + recordSize + 20;
  const view = new DataView(new ArrayBuffer(total));
  view.setUint32(0, 1, true);
  view.setUint32(4, 108, true);
  view.setUint32(40, 0x464d4520, true);
  view.setUint32(48, total, true);
  let at = 108;
  view.setUint32(at, 81, true);
  view.setUint32(at + 4, recordSize, true);
  view.setInt32(at + 32, source.x, true);
  view.setInt32(at + 36, source.y, true);
  view.setInt32(at + 40, source.cx, true);
  view.setInt32(at + 44, source.cy, true);
  view.setUint32(at + 48, 80, true);
  view.setUint32(at + 52, headerSize, true);
  view.setUint32(at + 56, 80 + headerSize, true);
  view.setUint32(at + 60, bitsSize, true);
  view.setUint32(at + 80, headerSize, true);
  if (headerSize === 12) {
    view.setUint16(at + 84, width, true);
    view.setUint16(at + 86, height, true);
  } else {
    view.setInt32(at + 84, width, true);
    view.setInt32(at + 88, height, true);
  }
  at += recordSize;
  view.setUint32(at, 14, true);
  view.setUint32(at + 4, 20, true);
  return new Uint8Array(view.buffer);
}

function sourceOf(bytes: Uint8Array): Source {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    x: view.getInt32(108 + 32, true),
    y: view.getInt32(108 + 36, true),
    cx: view.getInt32(108 + 40, true),
    cy: view.getInt32(108 + 44, true),
  };
}

describe('clampMetafileBitmapSources', () => {
  test('a source wider than its bitmap is clamped to the bitmap columns', () => {
    const input = emf(297, 214, { x: 0, y: 0, cx: 300, cy: 214 });
    const output = clampMetafileBitmapSources(input);
    expect(sourceOf(output)).toEqual({ x: 0, y: 0, cx: 297, cy: 214 });
    // The input is left untouched.
    expect(sourceOf(input).cx).toBe(300);
  });

  test('both axes and an offset origin are clamped', () => {
    expect(sourceOf(clampMetafileBitmapSources(emf(4, 4, { x: 2, y: 0, cx: 4, cy: 6 })))).toEqual({
      x: 2,
      y: 0,
      cx: 2,
      cy: 4,
    });
    expect(sourceOf(clampMetafileBitmapSources(emf(4, 4, { x: -1, y: 0, cx: 3, cy: 4 })))).toEqual({
      x: 0,
      y: 0,
      cx: 2,
      cy: 4,
    });
  });

  test('a top-down bitmap and a core header report their extent', () => {
    const topDown = emf(4, -4, { x: 0, y: 0, cx: 4, cy: 8 });
    expect(sourceOf(clampMetafileBitmapSources(topDown)).cy).toBe(4);
    const core = emf(4, 4, { x: 0, y: 0, cx: 8, cy: 4 }, 12);
    expect(sourceOf(clampMetafileBitmapSources(core)).cx).toBe(4);
  });

  test('records inside the bitmap, outside it entirely, and non-EMF bytes are unchanged', () => {
    const inside = emf(4, 4, { x: 0, y: 0, cx: 4, cy: 4 });
    expect(clampMetafileBitmapSources(inside)).toBe(inside);
    const outside = emf(4, 4, { x: 10, y: 0, cx: 4, cy: 4 });
    expect(clampMetafileBitmapSources(outside)).toBe(outside);
    const notEmf = new Uint8Array(200);
    expect(clampMetafileBitmapSources(notEmf)).toBe(notEmf);
  });

  test('a record whose size runs past the bytes stops the walk', () => {
    const broken = emf(4, 4, { x: 0, y: 0, cx: 8, cy: 4 });
    new DataView(broken.buffer).setUint32(108 + 4, 0x7ffffff0, true);
    expect(clampMetafileBitmapSources(broken)).toBe(broken);
  });
});

/** A 4×4 24-bit `BITMAPINFOHEADER` DIB, bottom-up unless `height` is negative. */
function dib(height = 4): Uint8Array {
  const view = new DataView(new ArrayBuffer(40 + 16 * 4));
  view.setUint32(0, 40, true);
  view.setInt32(4, 4, true);
  view.setInt32(8, height, true);
  view.setUint16(12, 1, true);
  view.setUint16(14, 24, true);
  return new Uint8Array(view.buffer);
}

/** A minimal EMF with one 108-byte-layout blit record (`EMR_STRETCHBLT` or `EMR_ALPHABLEND`). */
function emfBlt(type: number, source: Source, xform = [1, 0, 0, 1, 0, 0], cbBmi = 40): Uint8Array {
  const bitmap = dib();
  const recordSize = 108 + bitmap.byteLength;
  const total = 108 + recordSize + 20;
  const bytes = new Uint8Array(total);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 1, true);
  view.setUint32(4, 108, true);
  view.setUint32(40, 0x464d4520, true);
  view.setUint32(48, total, true);
  const at = 108;
  view.setUint32(at, type, true);
  view.setUint32(at + 4, recordSize, true);
  view.setInt32(at + 32, 60, true);
  view.setInt32(at + 36, 40, true);
  view.setInt32(at + 44, source.x, true);
  view.setInt32(at + 48, source.y, true);
  xform.forEach((value, index) => view.setFloat32(at + 52 + index * 4, value, true));
  view.setUint32(at + 84, 108, true);
  view.setUint32(at + 88, cbBmi, true);
  view.setUint32(at + 92, 148, true);
  view.setUint32(at + 96, 64, true);
  view.setInt32(at + 100, source.cx, true);
  view.setInt32(at + 104, source.cy, true);
  bytes.set(bitmap, at + 108);
  view.setUint32(at + recordSize, 14, true);
  view.setUint32(at + recordSize + 4, 20, true);
  return bytes;
}

function bltSourceOf(bytes: Uint8Array): Source {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    x: view.getInt32(108 + 44, true),
    y: view.getInt32(108 + 48, true),
    cx: view.getInt32(108 + 100, true),
    cy: view.getInt32(108 + 104, true),
  };
}

describe('clampMetafileBitmapSources on EMF blit records', () => {
  for (const [name, type] of [
    ['EMR_STRETCHBLT', 77],
    ['EMR_ALPHABLEND', 114],
  ] as const) {
    test(`${name} clamps its source and keeps its destination`, () => {
      const input = emfBlt(type, { x: -2, y: 0, cx: 6, cy: 6 });
      const output = clampMetafileBitmapSources(input);
      expect(bltSourceOf(output)).toEqual({ x: 0, y: 0, cx: 4, cy: 4 });
      const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
      expect([view.getInt32(108 + 32, true), view.getInt32(108 + 36, true)]).toEqual([60, 40]);
      expect(bltSourceOf(input).cx).toBe(6);
    });
  }

  test('a non-identity source transform or a missing bitmap leaves the record unchanged', () => {
    const scaled = emfBlt(77, { x: 0, y: 0, cx: 6, cy: 4 }, [2, 0, 0, 2, 0, 0]);
    expect(clampMetafileBitmapSources(scaled)).toBe(scaled);
    const noBitmap = emfBlt(77, { x: 0, y: 0, cx: 6, cy: 4 }, undefined, 0);
    expect(clampMetafileBitmapSources(noBitmap)).toBe(noBitmap);
  });

  test('a bitmap offset past the record end leaves the record unchanged', () => {
    const input = emfBlt(114, { x: 0, y: 0, cx: 6, cy: 4 });
    new DataView(input.buffer).setUint32(108 + 84, 0x7ffffff0, true);
    expect(clampMetafileBitmapSources(input)).toBe(input);
  });

  test('EMR_BITBLT, which has no source size, is unchanged', () => {
    const input = emfBlt(76, { x: 0, y: 0, cx: 6, cy: 4 });
    expect(clampMetafileBitmapSources(input)).toBe(input);
  });
});

interface WmfRect {
  readonly xSrc: number;
  readonly ySrc: number;
  readonly srcWidth: number;
  readonly srcHeight: number;
  readonly xDest: number;
  readonly yDest: number;
  readonly destWidth: number;
  readonly destHeight: number;
}

const WMF_FIELDS = {
  // META_STRETCHDIB: rop, ColorUsage, then the rectangles; META_DIBSTRETCHBLT has no ColorUsage.
  0x0f43: {
    srcHeight: 12,
    srcWidth: 14,
    ySrc: 16,
    xSrc: 18,
    destHeight: 20,
    destWidth: 22,
    yDest: 24,
    xDest: 26,
    dib: 28,
  },
  0x0b41: {
    srcHeight: 10,
    srcWidth: 12,
    ySrc: 14,
    xSrc: 16,
    destHeight: 18,
    destWidth: 20,
    yDest: 22,
    xDest: 24,
    dib: 26,
  },
} as const;

/** A placeable WMF with one DIB record of function `fn` over a 4×4 DIB. */
function wmf(fn: 0x0f43 | 0x0b41, rect: WmfRect, height = 4, placeable = true): Uint8Array {
  const fields = WMF_FIELDS[fn];
  const bitmap = dib(height);
  const recordSize = fields.dib + bitmap.byteLength;
  const start = placeable ? 22 : 0;
  const total = start + 18 + recordSize + 6;
  const bytes = new Uint8Array(total);
  const view = new DataView(bytes.buffer);
  if (placeable) view.setUint32(0, 0x9ac6cdd7, true);
  view.setUint16(start, 1, true);
  view.setUint16(start + 2, 9, true);
  view.setUint16(start + 4, 0x0300, true);
  view.setUint32(start + 6, total / 2, true);
  const at = start + 18;
  view.setUint32(at, recordSize / 2, true);
  view.setUint16(at + 4, fn, true);
  for (const key of Object.keys(rect) as (keyof WmfRect)[])
    view.setInt16(at + fields[key], rect[key], true);
  bytes.set(bitmap, at + fields.dib);
  view.setUint32(at + recordSize, 3, true);
  return bytes;
}

function wmfRectOf(bytes: Uint8Array, fn: 0x0f43 | 0x0b41, placeable = true): WmfRect {
  const fields = WMF_FIELDS[fn];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const at = (placeable ? 22 : 0) + 18;
  const read = (key: keyof WmfRect) => view.getInt16(at + fields[key], true);
  return {
    xSrc: read('xSrc'),
    ySrc: read('ySrc'),
    srcWidth: read('srcWidth'),
    srcHeight: read('srcHeight'),
    xDest: read('xDest'),
    yDest: read('yDest'),
    destWidth: read('destWidth'),
    destHeight: read('destHeight'),
  };
}

const full = {
  xSrc: 0,
  ySrc: 0,
  srcWidth: 4,
  srcHeight: 4,
  xDest: 0,
  yDest: 0,
  destWidth: 60,
  destHeight: 60,
};

describe('clampMetafileBitmapSources on WMF DIB records', () => {
  for (const [name, fn] of [
    ['META_STRETCHDIB', 0x0f43],
    ['META_DIBSTRETCHBLT', 0x0b41],
  ] as const) {
    test(`${name} past the right edge keeps its scale and shrinks its destination`, () => {
      const input = wmf(fn, { ...full, srcWidth: 6, destWidth: 90 });
      expect(wmfRectOf(clampMetafileBitmapSources(input), fn)).toEqual({
        ...full,
        srcWidth: 4,
        destWidth: 60,
      });
      expect(wmfRectOf(input, fn).srcWidth).toBe(6);
    });

    test(`${name} before the left edge moves its destination start`, () => {
      const input = wmf(fn, { ...full, xSrc: -2, srcWidth: 6, destWidth: 90 });
      expect(wmfRectOf(clampMetafileBitmapSources(input), fn)).toEqual({
        ...full,
        xDest: 30,
        destWidth: 60,
      });
    });
  }

  test('rows above a bottom-up bitmap leave the top of the destination blank', () => {
    const input = wmf(0x0f43, { ...full, srcHeight: 6, destHeight: 90 });
    expect(wmfRectOf(clampMetafileBitmapSources(input), 0x0f43)).toEqual({
      ...full,
      yDest: 30,
      destHeight: 60,
    });
    const below = wmf(0x0f43, { ...full, ySrc: -2, srcHeight: 6, destHeight: 90 });
    expect(wmfRectOf(clampMetafileBitmapSources(below), 0x0f43)).toEqual({
      ...full,
      destHeight: 60,
    });
  });

  test('rows below a top-down bitmap leave the bottom of the destination blank', () => {
    const input = wmf(0x0f43, { ...full, srcHeight: 6, destHeight: 90 }, -4);
    expect(wmfRectOf(clampMetafileBitmapSources(input), 0x0f43)).toEqual({
      ...full,
      destHeight: 60,
    });
  });

  test('META_DIBSTRETCHBLT counts rows from the top of a bottom-up bitmap', () => {
    const input = wmf(0x0b41, { ...full, srcHeight: 6, destHeight: 90 });
    expect(wmfRectOf(clampMetafileBitmapSources(input), 0x0b41)).toEqual({
      ...full,
      destHeight: 60,
    });
    const above = wmf(0x0b41, { ...full, ySrc: -2, srcHeight: 6, destHeight: 90 });
    expect(wmfRectOf(clampMetafileBitmapSources(above), 0x0b41)).toEqual({
      ...full,
      yDest: 30,
      destHeight: 60,
    });
  });

  test('a WMF without a placeable header is read too', () => {
    const input = wmf(0x0b41, { ...full, srcWidth: 6, destWidth: 90 }, 4, false);
    expect(wmfRectOf(clampMetafileBitmapSources(input), 0x0b41, false).srcWidth).toBe(4);
  });

  test('records inside the bitmap and records past the bytes are unchanged', () => {
    const inside = wmf(0x0f43, full);
    expect(clampMetafileBitmapSources(inside)).toBe(inside);
    const broken = wmf(0x0f43, { ...full, srcWidth: 6 });
    new DataView(broken.buffer).setUint32(22 + 18, 0x7ffffff0, true);
    expect(clampMetafileBitmapSources(broken)).toBe(broken);
  });
});
