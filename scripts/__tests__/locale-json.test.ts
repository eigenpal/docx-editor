// `i18n:fix` and `i18n:new` write locale files through `serializeLocaleJson`. It keeps
// bidirectional controls escaped, so a fix leaves the Arabic and Hebrew files unchanged (#2355).

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { readLocaleCodes } from '../../packages/i18n/locale-files.mjs';
import { serializeLocaleJson } from '../lib/locale-json.mjs';

const I18N = join(import.meta.dir, '..', '..', 'packages', 'i18n');

describe('serializeLocaleJson', () => {
  test('escapes bidirectional controls and keeps other text as it is', () => {
    const value = {
      formula: 'نص ⁦\\matrix(a)⁩ نص',
      marks: '‎‏؜‪‫‬‭‮⁧⁨',
      joiner: 'می‌خواهم',
    };
    const text = serializeLocaleJson(value);
    expect(text).toContain('"formula": "نص \\u2066\\\\matrix(a)\\u2069 نص"');
    expect(text).toContain(
      '"marks": "\\u200E\\u200F\\u061C\\u202A\\u202B\\u202C\\u202D\\u202E\\u2067\\u2068"'
    );
    // A zero-width non-joiner is part of the word in Persian text: it stays a character.
    expect(text).toContain('"joiner": "می‌خواهم"');
    expect(text.endsWith('}\n')).toBe(true);
    expect(JSON.parse(text)).toEqual(value);
  });

  // Every locale round-trips, so `i18n:fix` changes no file that is in sync. This also
  // rejects a raw bidirectional control pasted into a locale by hand.
  for (const file of readLocaleCodes(I18N).map((code) => `${code}.json`)) {
    test(`rewrites ${file} byte for byte`, () => {
      const source = readFileSync(join(I18N, file), 'utf-8');
      expect(serializeLocaleJson(JSON.parse(source))).toBe(source);
    });
  }
});
