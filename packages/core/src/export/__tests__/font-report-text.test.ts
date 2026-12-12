import { expect, test } from 'bun:test';
import { fontFailureText, fontSubstitutionNotice } from '../font-report-text.ts';
import type { ExportFontFamilyResolution } from '../document-export-font-resolution.ts';

test('a failed face names its family, URL, and reason', () => {
  expect(
    fontFailureText({
      request: { family: 'Brand Sans' },
      url: 'file:///fonts/Brand.ttf',
      reason: 'networkError',
      diagnostic: 'fetch failed',
    })
  ).toBe('Brand Sans (file:///fonts/Brand.ttf): networkError: fetch failed');
  expect(fontFailureText(new Error('Source unavailable'))).toBe('Source unavailable');
  // A failed packaged file of @docx-editor.dev/fonts.
  expect(
    fontFailureText({
      family: 'Calibri',
      file: 'file:///fonts/Carlito-Regular.ttf',
      code: 'loadFailed',
      diagnostic: 'fetch failed',
    })
  ).toBe('Calibri (file:///fonts/Carlito-Regular.ttf): loadFailed: fetch failed');
  expect(fontFailureText(42)).toBe('unknown error');
  const hostile = Object.defineProperty({}, 'reason', {
    get() {
      throw new Error('no');
    },
  });
  expect(fontFailureText(hostile)).toBe('unknown error');
});

const family = (
  name: string,
  sourceFamily: string,
  match?: 'metric' | 'similar' | 'coverage'
): ExportFontFamilyResolution => ({
  family: name,
  coverage: 'none',
  faces: [
    {
      weight: 400,
      style: 'normal',
      sourceFamily,
      via: 'substitution',
      ...(match ? { substitution: { match } as never } : {}),
    },
  ],
});

test('the notice names a face of other widths and marks script fallback faces', () => {
  expect(fontSubstitutionNotice(family('Corbel', 'Acme Sans', 'similar'))).toEqual({
    family: 'Corbel',
    sourceFamily: 'Acme Sans',
    scriptFallback: false,
    message:
      'Corbel is drawn in Acme Sans, a face with other widths; line and page breaks can differ',
  });
  expect(
    fontSubstitutionNotice(family('SimSun', 'Noto Sans CJK JP', 'coverage'))?.scriptFallback
  ).toBe(true);
  expect(fontSubstitutionNotice(family('Legacy', 'Acme Sans', 'metric'))).toBeUndefined();
});
