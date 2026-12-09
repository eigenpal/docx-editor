// Image authoring preflight — parity with the React adapter's PNG physical-density sizing and
// TIFF conversion.

import './dom-setup.ts';

import { describe, expect, test } from 'bun:test';
import { normalizeImageBytes, prepareImageBytes } from '../src/editor/images/normalizeImageFile.ts';
import { validateRasterHeader } from '@docx-editor.dev/core/editor';
import { baselineRgbTiff, extentOnlyTiff } from '../../core/src/store/__tests__/tiff-test-bytes.ts';

const PNG_1X1 = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
  ),
  (c) => c.charCodeAt(0)
);

function pngWithPhysicalSize(width: number, height: number, pixelsPerMeter: number): Uint8Array {
  const source = PNG_1X1.slice();
  const writeUint32 = (bytes: Uint8Array, offset: number, value: number): void => {
    bytes[offset] = (value >>> 24) & 0xff;
    bytes[offset + 1] = (value >>> 16) & 0xff;
    bytes[offset + 2] = (value >>> 8) & 0xff;
    bytes[offset + 3] = value & 0xff;
  };
  writeUint32(source, 16, width);
  writeUint32(source, 20, height);
  const phys = Uint8Array.from([
    0, 0, 0, 9, 0x70, 0x48, 0x59, 0x73, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0,
  ]);
  writeUint32(phys, 8, pixelsPerMeter);
  writeUint32(phys, 12, pixelsPerMeter);
  const out = new Uint8Array(source.length + phys.length);
  out.set(source.subarray(0, 33));
  out.set(phys, 33);
  out.set(source.subarray(33), 33 + phys.length);
  return out;
}

describe('inserts validated image files', () => {
  test('uses PNG physical resolution for the inserted size', () => {
    const normalized = normalizeImageBytes(pngWithPhysicalSize(144, 72, 5669));
    expect(normalized.ok).toBe(true);
    if (!normalized.ok) return;
    expect(normalized.widthPoints).toBe(72);
    expect(normalized.heightPoints).toBe(36);
  });

  test('converts a TIFF to PNG and sizes it from the TIFF resolution', async () => {
    const tiff = baselineRgbTiff(288, 144, true, { x: [144, 1], y: [144, 1], unit: 2 });
    const refused = normalizeImageBytes(tiff);
    expect(refused.ok ? null : refused.reasonKey).toBe('imageInsert.errors.unsupportedFormat');
    const prepared = await prepareImageBytes(tiff);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.mime).toBe('image/png');
    expect(validateRasterHeader(prepared.bytes, 'image/png')).toMatchObject({
      pixelWidth: 288,
      pixelHeight: 144,
    });
    expect(prepared.widthPoints).toBeCloseTo(144, 1);
    expect(prepared.heightPoints).toBeCloseTo(72, 1);
  });

  test('a TIFF larger than the default encoded limit converts, because the PNG is stored', async () => {
    // 3000 × 3800 uncompressed RGB is about 34 MB, over the 32 MB default for stored pictures.
    const tiff = baselineRgbTiff(3000, 3800, true, { x: [300, 1], y: [300, 1], unit: 2 });
    expect(tiff.byteLength).toBeGreaterThan(32 * 1024 * 1024);
    const prepared = await prepareImageBytes(tiff);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.mime).toBe('image/png');
    expect(prepared.bytes.byteLength).toBeLessThan(32 * 1024 * 1024);
    expect(prepared.widthPoints).toBeCloseTo(720, 0);
  });

  test('refuses a TIFF that is too large or unreadable', async () => {
    const big = await prepareImageBytes(extentOnlyTiff(20_000, 20_000));
    expect(big.ok ? null : big.reasonKey).toBe('imageInsert.errors.oversize');
    const broken = await prepareImageBytes(extentOnlyTiff(4, 4));
    expect(broken.ok ? null : broken.reasonKey).toBe('imageInsert.errors.invalidSignature');
  });
});
