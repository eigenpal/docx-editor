// `convertTiffToPng` turns a TIFF into PNG bytes with no DOM, for the server image port and for
// a TIFF picture that the editor inserts. The PNG keeps the TIFF resolution.

import { describe, expect, test } from 'bun:test';
import { convertTiffToPng } from '../tiff-png.ts';
import { sniffImageMime, validatePngHeader } from '../image-resources.ts';
import { readPngPhysicalDensity } from '../png-physical-density.ts';
import { resolveImageResourceLimits } from '../../runtime/limits.ts';
import { baselineRgbTiff, extentOnlyTiff } from '../../__tests__/tiff-test-bytes.ts';

const LIMITS = resolveImageResourceLimits();

async function convertedPng(bytes: Uint8Array): Promise<Uint8Array> {
  const result = await convertTiffToPng(bytes, LIMITS);
  if (!result.ok) throw new Error(`conversion refused: ${result.reason}`);
  return result.bytes;
}

describe('convertTiffToPng', () => {
  test('a baseline TIFF converts to a PNG of the same extent', async () => {
    const png = await convertedPng(baselineRgbTiff(96, 64));
    expect(sniffImageMime(png)).toBe('image/png');
    expect(validatePngHeader(png)).toMatchObject({ pixelWidth: 96, pixelHeight: 64 });
  });

  test('a big-endian TIFF converts too', async () => {
    const png = await convertedPng(baselineRgbTiff(12, 10, false));
    expect(validatePngHeader(png)).toMatchObject({ pixelWidth: 12, pixelHeight: 10 });
  });

  test('a TIFF with no resolution gives a PNG with no density', async () => {
    const png = await convertedPng(baselineRgbTiff(8, 8));
    expect(readPngPhysicalDensity(png)).toBeNull();
  });

  test('the TIFF resolution in inches carries into the PNG density', async () => {
    const png = await convertedPng(
      baselineRgbTiff(8, 8, true, { x: [300, 1], y: [150, 1], unit: 2 })
    );
    const density = readPngPhysicalDensity(png)!;
    expect(density.dpiX).toBeCloseTo(300, 0);
    expect(density.dpiY).toBeCloseTo(150, 0);
  });

  test('a TIFF resolution without a unit reads as inches', async () => {
    const png = await convertedPng(baselineRgbTiff(8, 8, true, { x: [200, 1], y: [200, 1] }));
    expect(readPngPhysicalDensity(png)!.dpiX).toBeCloseTo(200, 0);
  });

  test('a TIFF resolution in centimetres converts to dots per inch', async () => {
    const png = await convertedPng(
      baselineRgbTiff(8, 8, true, { x: [118, 1], y: [118, 1], unit: 3 })
    );
    expect(readPngPhysicalDensity(png)!.dpiX).toBeCloseTo(118 * 2.54, 0);
  });

  test('a TIFF resolution with no absolute unit gives no density', async () => {
    const png = await convertedPng(
      baselineRgbTiff(8, 8, true, { x: [72, 1], y: [72, 1], unit: 1 })
    );
    expect(readPngPhysicalDensity(png)).toBeNull();
  });

  test('an out-of-range or zero-denominator TIFF resolution gives no density', async () => {
    const huge = await convertedPng(baselineRgbTiff(8, 8, true, { x: [9600, 1], y: [9600, 1] }));
    expect(readPngPhysicalDensity(huge)).toBeNull();
    const zero = await convertedPng(baselineRgbTiff(8, 8, true, { x: [300, 0], y: [300, 0] }));
    expect(readPngPhysicalDensity(zero)).toBeNull();
  });

  test('a TIFF whose declared extent exceeds the limits refuses as oversize', async () => {
    const result = await convertTiffToPng(extentOnlyTiff(LIMITS.maxDimension + 1, 1), LIMITS);
    expect(result).toEqual({ ok: false, reason: 'oversize' });
    const tight = resolveImageResourceLimits({ maxPixels: 100 });
    expect(await convertTiffToPng(baselineRgbTiff(20, 20), tight)).toEqual({
      ok: false,
      reason: 'oversize',
    });
  });

  test('bytes that are not a readable TIFF refuse as invalid', async () => {
    expect(await convertTiffToPng(new Uint8Array([0x49, 0x49, 42, 0]), LIMITS)).toEqual({
      ok: false,
      reason: 'invalid',
    });
  });

  test('a valid header with no strip data rejects, so a caller can tell a decoder failure', async () => {
    await expect(convertTiffToPng(extentOnlyTiff(4, 4), LIMITS)).rejects.toThrow();
  });

  test('bytes over the encoded size limit refuse as oversize before any parsing', async () => {
    const tight = resolveImageResourceLimits({ maxEncodedBytes: 64 });
    expect(await convertTiffToPng(baselineRgbTiff(8, 8), tight)).toEqual({
      ok: false,
      reason: 'oversize',
    });
  });
});
