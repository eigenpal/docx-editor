// A hex color code such as `#RRGGBB` is left-to-right text. In a right-to-left catalog, the code
// sits in a left-to-right isolate (U+2066 to U+2069) or follows a left-to-right mark (U+200E).
// Without one, the bidirectional algorithm paints `#` after the digits (#2434).

import { describe, expect, test } from 'bun:test';
import { catalogDirection } from './direction';
import { locales } from './index';

const HEX_CODE = /#RRGGBB/g;

function leafStrings(value: unknown, path: string, out: Array<[string, string]>): void {
  if (typeof value === 'string') out.push([path, value]);
  else if (value && typeof value === 'object')
    for (const [key, child] of Object.entries(value)) leafStrings(child, `${path}.${key}`, out);
}

/** Paths of strings with a hex code that is not marked as left-to-right text. */
function unmarkedHexCodes(catalog: unknown): string[] {
  const strings: Array<[string, string]> = [];
  leafStrings(catalog, '', strings);
  return strings
    .filter(([, text]) =>
      [...text.matchAll(HEX_CODE)].some((match) => {
        const before = text[match.index - 1];
        const after = text[match.index + match[0].length];
        const isolated = before === '⁦' && after === '⁩';
        return !isolated && before !== '‎';
      })
    )
    .map(([path]) => path.slice(1));
}

const rtlCatalogs = Object.entries(locales).filter(
  ([, catalog]) => catalogDirection(catalog) === 'rtl'
);

describe('hex color codes in right-to-left catalogs', () => {
  test('the shipped right-to-left catalogs are checked', () => {
    expect(rtlCatalogs.map(([name]) => name).sort()).toEqual(['ar', 'he']);
  });

  for (const [name, catalog] of rtlCatalogs) {
    test(`${name} marks each hex code as left-to-right text`, () => {
      expect(unmarkedHexCodes(catalog)).toEqual([]);
    });
  }

  test('a bare code is reported', () => {
    expect(unmarkedHexCodes({ a: { b: 'צבע #RRGGBB.' } })).toEqual(['a.b']);
  });
});
