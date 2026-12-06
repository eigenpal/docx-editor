// A face that the shaper cannot measure as the browser paints it (rules only in `morx`, `kerx`, or `trak`, an axis the
// browser sets from the painted size) measures on the browser canvas, and reports
// `browserMeasuredFace` once. A shaped face and the fixed fallback keep the shaper.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { EditorFontError, FontConfiguration, FontSource } from '../../contracts/editor.ts';
import {
  DEFAULT_RUN_STYLE,
  HARFBUZZ_SHAPING_LIBRARY,
  createFixedMeasurer,
  createFontResourceSnapshot,
  createHarfBuzzTextShaper,
  harfBuzzFontValidator,
  initializeHarfBuzz,
  sha256FontBytes,
  type FontRequest,
  type LayoutShapingOptions,
} from '../../layout/index.ts';
import { fvarTable, withTables } from '../../layout/__tests__/sfnt-test-tables.ts';
import { fontDiagnosticCode } from '../diagnostic-codes.ts';
import { resolvedFontMeasurement } from '../resolved-font-measurement.ts';

await initializeHarfBuzz();

const variableFace = new Uint8Array(
  readFileSync(
    new URL('../../layout/__tests__/fixtures/fonts/variable-weight.ttf', import.meta.url)
  )
);

const REQUEST: FontRequest = { family: 'Browser Shaped', weight: 400, style: 'normal' };

function measurementOf(bytes: Uint8Array, producer: string) {
  const sources: FontSource[] = [
    { request: REQUEST, id: 'face', bytes, hash: sha256FontBytes(bytes), faceIndex: 0 },
  ];
  const fonts = createFontResourceSnapshot({
    epoch: 1,
    maxFontBytes: 2_000_000,
    resources: sources,
    validateFont: harfBuzzFontValidator,
  });
  const configuration: FontConfiguration = {
    epoch: 1,
    maxFontBytes: 2_000_000,
    sources,
    defaultFont: { family: REQUEST.family, sizeHalfPoints: 24 },
  };
  const shaping: LayoutShapingOptions = {
    fonts,
    shaper: createHarfBuzzTextShaper(),
    defaultFont: configuration.defaultFont,
    environment: {
      script: 'Latn',
      variationAxes: {},
      shapingLibrary: HARFBUZZ_SHAPING_LIBRARY,
      unicodeDataVersion: '16.0.0',
      normalization: 'none',
      language: 'en',
      features: {},
      fixedPointScale: 1000,
      roundingMode: 'halfToEven',
    },
    ligatureCaretPolicy: 'cluster-edges-only',
    operation: {
      resourceEpoch: 1,
      configEpoch: 1,
      extensionFingerprint: 'browser-measured-faces',
      shapingHash: 'test',
      producerVersion: 1,
    },
  };
  // The fixed measurer stands in for the canvas: only the producer says which one it is.
  const fallback = { measurer: createFixedMeasurer(), producer };
  const errors: EditorFontError[] = [];
  const { measurer } = resolvedFontMeasurement(shaping, configuration, fallback, 1, 1, (error) =>
    errors.push(error)
  );
  const style = { ...DEFAULT_RUN_STYLE, fontFamily: REQUEST.family, fontSizePt: 12 };
  return { measurer, fallback, errors, style };
}

describe('faces the browser measures', () => {
  const aatOnly = withTables(variableFace, { morx: new Uint8Array(8) });
  const opticalSize = withTables(variableFace, {
    fvar: fvarTable([
      { tag: 'wght', min: 100, default: 100, max: 900 },
      { tag: 'opsz', min: 8, default: 12, max: 72 },
    ]),
  });

  for (const [name, bytes, phrase] of [
    ['shaping rules only in morx', aatOnly, 'morx'],
    ['an optical size axis', opticalSize, 'opsz'],
  ] as const) {
    test(`a face with ${name} measures on the canvas and reports once`, () => {
      const { measurer, fallback, errors, style } = measurementOf(
        bytes,
        'canvas-measurer+embedded'
      );
      expect(measurer.hasResolvedFont?.(style)).toBe(false);
      expect(measurer.measure('abc', style)).toBe(fallback.measurer.measure('abc', style));
      measurer.measure('abcd', style);
      expect(errors).toHaveLength(1);
      expect(errors[0]!.code).toBe('browserMeasuredFace');
      expect(errors[0]!.request).toEqual(REQUEST);
      expect(errors[0]!.diagnostic).toContain(phrase);
      // The message names no family: hosts log messages.
      expect(errors[0]!.message).not.toContain(REQUEST.family);
      expect(fontDiagnosticCode(errors[0]!.code)).toBe('font.browser-measured');
    });

    test(`a face with ${name} keeps the shaper when the fallback is the fixed measurer`, () => {
      const { measurer, errors, style } = measurementOf(bytes, 'fixed-measurer');
      expect(measurer.hasResolvedFont?.(style)).toBe(true);
      expect(errors).toHaveLength(0);
    });
  }

  test('a variable weight face shapes, at its registered weight', () => {
    const { measurer, errors, style } = measurementOf(variableFace, 'canvas-measurer+embedded');
    expect(measurer.hasResolvedFont?.(style)).toBe(true);
    // Letters advance 650 units at weight 400 on a 1000-unit em: 7.8 pt each at 12 pt.
    expect(measurer.measure('ab', style)).toBeCloseTo(15.6, 5);
    expect(errors).toHaveLength(0);
  });
});
