// The Vue copy of `downloadName` must stay linear on a hostile title, like the React one.
// The full behavior suite lives in `packages/react/test/menu-download-name.test.ts`;
// `check:adapter-mirror` keeps the two copies byte-identical so that suite covers both.

import { describe, expect, test } from 'bun:test';
import { downloadName } from '../src/editor/menu/download.ts';

describe('downloadName', () => {
  test('a copy has a distinct, bounded name even at the filename limit', () => {
    expect(downloadName('Report.docx', true)).toBe('Report (2).docx');
    expect(downloadName('Report', true, 'REPORT (2).docx')).toBe('Report (3).docx');
    const capped = 'a'.repeat(196);
    expect(downloadName(capped + ' (2)', true, capped + ' (3).docx')).toBe(capped + ' (4).docx');
    expect(downloadName(undefined, true)).toBe('document (2).docx');
    expect(downloadName('NUL', true)).toBe('document (2).docx');
    for (const title of ['a'.repeat(196) + ' (2)', '報告書'.repeat(100)]) {
      const copy = downloadName(title, true);
      expect(copy).not.toBe(downloadName(title));
      expect(new TextEncoder().encode(copy).length).toBeLessThanOrEqual(205);
    }
  });

  test('a long run of dots and spaces before the end stays linear', () => {
    expect(downloadName(`a${'. '.repeat(100_000)}b`)).toBe('a.docx');
    expect(downloadName(`a${'. '.repeat(100_000)}`)).toBe('a.docx');
  });

  test('a device name with an extension and a padded suffix are handled', () => {
    expect(downloadName('NUL')).toBe('document.docx');
    expect(downloadName('NUL.tar')).toBe('_NUL.tar.docx');
    expect(downloadName('report.docx ')).toBe('report.docx');
  });

  test('truncation that ends on a dot or a space does not leave one', () => {
    expect(downloadName(`${'a'.repeat(199)}.b`)).toBe(`${'a'.repeat(199)}.docx`);
    expect(downloadName(`${'a'.repeat(199)} b`)).toBe(`${'a'.repeat(199)}.docx`);
  });
});
