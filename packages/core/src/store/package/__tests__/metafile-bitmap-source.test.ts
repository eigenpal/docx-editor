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
