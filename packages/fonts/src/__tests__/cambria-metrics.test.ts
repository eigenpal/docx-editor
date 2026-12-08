// The packaged Caladea must measure like Cambria, or text set in Cambria wraps and
// paginates differently. Caladea 1.002 keeps Cambria's advance widths and line height.
// Later Caladea releases (huertatipografica/Caladea, and the Google Fonts build) do not:
// they have proportional digits, other advance widths, and a 1.15 em line. These numbers
// fail on those builds.
//
// The reference widths are sums of Cambria's own `hmtx` advances at 10 pt, without
// kerning. They are measured values, not Caladea output, so the test checks the substitute
// against the family it stands in for.

import { describe, expect, test } from 'bun:test';
import {
  composeFontConfiguration,
  createLayoutShaping,
  disposeLayoutShaping,
} from '@docx-editor.dev/core/editor';
import {
  DEFAULT_RUN_STYLE,
  FontResolutionError,
  createFixedMeasurer,
  createLayoutShapedMeasurer,
} from '@docx-editor.dev/core/layout';
import { loadDefaultFonts } from '../index.ts';

const assetFetcher = (async (input: RequestInfo | URL) =>
  new Response(await Bun.file(new URL(String(input))).arrayBuffer())) as typeof fetch;

/** Cambria widths in points at 10 pt, per face: [bold, italic, text, width]. */
const CAMBRIA_WIDTHS: readonly (readonly [boolean, boolean, string, number])[] = [
  [false, false, 'Page 1 of 2024', 63.01],
  [false, false, 'Reliable page breaks', 88.11],
  [false, false, 'Quarterly totals: 0123456789', 127.61],
  [true, false, 'Page 1 of 2024', 67.17],
  [true, false, 'Reliable page breaks', 95.73],
  [true, false, 'Quarterly totals: 0123456789', 137.3],
  [false, true, 'Page 1 of 2024', 61.62],
  [false, true, 'Reliable page breaks', 86.18],
  [false, true, 'Quarterly totals: 0123456789', 123.8],
  [true, true, 'Page 1 of 2024', 66.14],
  [true, true, 'Reliable page breaks', 93.79],
  [true, true, 'Quarterly totals: 0123456789', 134.17],
];

describe('Cambria substitute metrics', () => {
  test('Caladea measures Cambria text within 0.1 pt and keeps its line height', async () => {
    const fragment = await loadDefaultFonts({ families: ['Cambria'], fetcher: assetFetcher });
    expect(fragment.failures).toEqual([]);
    const shaping = await createLayoutShaping(composeFontConfiguration(fragment));
    try {
      const measurer = createLayoutShapedMeasurer(shaping, {
        resolveFont: (style) => {
          const resolved = shaping.fonts.resolve({
            family: style.fontFamily ?? 'Cambria',
            weight: style.bold ? 700 : 400,
            style: style.italic ? 'italic' : 'normal',
          });
          return resolved instanceof FontResolutionError ? null : resolved;
        },
        fallback: createFixedMeasurer(),
      });
      const base = { ...DEFAULT_RUN_STYLE, fontFamily: 'Cambria', fontSizePt: 10 };
      for (const [bold, italic, text, cambria] of CAMBRIA_WIDTHS) {
        const width = measurer.measure(text, { ...base, bold, italic });
        expect({ bold, italic, text, withinTenthPt: Math.abs(width - cambria) < 0.1 }).toEqual({
          bold,
          italic,
          text,
          withinTenthPt: true,
        });
      }
      // Cambria's digits are tabular: every digit has the same advance.
      const digits = [...'0123456789'].map((digit) => measurer.measure(digit, base));
      expect(new Set(digits).size).toBe(1);
      // Cambria's line is 2401/2048 = 1.1724 em; Caladea 1.002 has 1.172 em.
      const line = measurer.lineMetrics(base);
      expect(Math.abs(line.height - 11.724)).toBeLessThan(0.01);
    } finally {
      disposeLayoutShaping(shaping);
    }
  });
});
