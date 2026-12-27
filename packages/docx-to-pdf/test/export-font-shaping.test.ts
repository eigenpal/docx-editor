/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { exportFontShaping, PDF_MAX_SHAPING_FONT_BYTES } from '../src/open-session.ts';

import { exportPdf } from '../src/index.ts';
import { docx, paragraph } from './fixture.ts';

test('PDF export shapes installed faces larger than the editor default', () => {
  // SimSun ships as an 18 MB collection, above the 16 MiB editor default.
  expect(exportFontShaping({})).toEqual({ maxFontBytes: PDF_MAX_SHAPING_FONT_BYTES });
  expect(PDF_MAX_SHAPING_FONT_BYTES).toBeGreaterThan(18_008_680);
});

test('an explicit shaping limit wins', () => {
  expect(exportFontShaping({ fontShaping: { maxFontBytes: 1024 } })).toEqual({
    maxFontBytes: 1024,
  });
});

test('an empty shaping object keeps the PDF export default', () => {
  expect(exportFontShaping({ fontShaping: {} })).toEqual({
    maxFontBytes: PDF_MAX_SHAPING_FONT_BYTES,
  });
});

test('PDF keeps text past the font request and reports the substitute', async () => {
  const input = docx(
    Array.from({ length: 70 }, (_, i) =>
      paragraph('Record ' + i, `<w:rPr><w:rFonts w:ascii="Archive Sans ${i}"/><w:b/><w:i/></w:rPr>`)
    ).join('')
  );
  const result = await exportPdf(input, { useSystemFonts: false });
  expect(result.diagnostics.filter((d) => d.code === 'unshaped-text')).toEqual([]);
  for (const family of ['Archive Sans 59', 'Archive Sans 69']) {
    const row = result.fontResolution.families.find((entry) => entry.family === family);
    expect(row?.coverage).toBe('none');
    expect(row?.faces).toContainEqual(
      expect.objectContaining({
        weight: 700,
        style: 'italic',
        via: 'substitution',
        sourceFamily: 'Liberation Sans',
      })
    );
  }
});

test('PDF keeps the last requested family when substitutions fill before glyph fallbacks', async () => {
  const input = docx(
    Array.from({ length: 64 }, (_, i) =>
      paragraph('Record ' + i, `<w:rPr><w:rFonts w:ascii="Set ${i}"/></w:rPr>`)
    ).join('')
  );
  const result = await exportPdf(input, { useSystemFonts: false, glyphFallbacks: [] });
  expect(result.diagnostics.filter((d) => d.code === 'unshaped-text')).toEqual([]);
  const last = result.fontResolution.families.find((entry) => entry.family === 'Set 63');
  expect(last?.coverage).toBe('none');
  expect(last?.faces[0]?.via).toBe('substitution');
});
