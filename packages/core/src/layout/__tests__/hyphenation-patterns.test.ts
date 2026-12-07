// Liang's algorithm over the bundled hyph-utf8 patterns, and their load on first use.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  forgetHyphenationLanguageForTest,
  hyphenationPatternsLoading,
  hyphenationPatternsRevision,
  hyphenatorForLanguage,
  loadHyphenationLanguages,
  onHyphenationPatternsLoaded,
  supportsHyphenationLanguage,
} from '../hyphenation/hyphenation-languages.ts';
import { createHyphenator, type Hyphenator } from '../hyphenation/liang-hyphenator.ts';

function hyphenated(hyphenator: Hyphenator, word: string): string {
  let shown = '';
  let from = 0;
  for (const point of hyphenator.points(word)) {
    shown += `${word.slice(from, point)}-`;
    from = point;
  }
  return shown + word.slice(from);
}

test('patterns set odd values between letters, and the largest value wins', () => {
  const hyphenator = createHyphenator({
    leftMin: 1,
    rightMin: 1,
    patterns: 'a1b b2c .c1',
    exceptions: '',
  });
  expect(hyphenated(hyphenator, 'abab')).toBe('a-ba-b');
  // `b2c` holds the even value 2 between b and c: no break there.
  expect(hyphenated(hyphenator, 'abc')).toBe('a-bc');
});

test('minimum letters before and after a hyphen, and exceptions, apply', () => {
  const hyphenator = createHyphenator({
    leftMin: 2,
    rightMin: 3,
    patterns: '1b',
    exceptions: 'Ab-bb-bbb',
  });
  expect(hyphenated(hyphenator, 'abbbbb')).toBe('ab-b-bbb');
  expect(hyphenated(hyphenator, 'aBbbbb')).toBe('aB-b-bbb');
  // The exception word keeps its own points instead of the pattern points `ab-b-b-bbb`.
  expect(hyphenated(hyphenator, 'aBBBBBB')).toBe('aB-BB-BBB');
  expect(hyphenated(hyphenator, 'abbbbbbb'.slice(0, 4))).toBe('abbb');
  expect(hyphenator.points('x'.repeat(65))).toEqual([]);
});

test('bundled languages load on first use and notify listeners', async () => {
  expect(supportsHyphenationLanguage('de-AT')).toBe(true);
  expect(supportsHyphenationLanguage('nn-NO')).toBe(true);
  expect(supportsHyphenationLanguage('sv-SE')).toBe(true);
  expect(supportsHyphenationLanguage('is-IS')).toBe(true);
  expect(supportsHyphenationLanguage('fi-FI')).toBe(false);
  expect(supportsHyphenationLanguage(null)).toBe(false);
  expect(hyphenatorForLanguage('fr-FR')).toBeUndefined();

  // Another test file in the same process may have loaded Danish already.
  forgetHyphenationLanguageForTest('da');
  const revision = hyphenationPatternsRevision();
  let notified = 0;
  const stop = onHyphenationPatternsLoaded(() => (notified += 1));
  // The first request starts the load and answers nothing yet.
  expect(hyphenatorForLanguage('da-DK')).toBeUndefined();
  const loading = hyphenationPatternsLoading();
  expect(loading).not.toBeNull();
  await loading;
  stop();
  expect(notified).toBe(1);
  expect(hyphenationPatternsRevision()).toBe(revision + 1);
  expect(hyphenationPatternsLoading()).toBeNull();
  expect(hyphenated(hyphenatorForLanguage('da-DK')!, 'arbejdsmarkedet')).toBe(
    'ar-bejds-mar-ke-det'
  );
});

test('German and Norwegian patterns hyphenate long compounds', async () => {
  await loadHyphenationLanguages(['de-CH', 'nb-NO']);
  const german = hyphenatorForLanguage('de-DE')!;
  expect(hyphenated(german, 'Bundesverfassungsgericht')).toBe('Bun-des-ver-fas-sungs-ge-richt');
  expect(hyphenated(german, 'Straße')).toBe('Stra-ße');
  expect(hyphenated(hyphenatorForLanguage('no')!, 'utviklingen')).toBe('ut-vik-lin-gen');
  // A Norwegian exception word keeps its listed points.
  expect(hyphenated(hyphenatorForLanguage('nn')!, 'Antwerpen')).toBe('Ant-wer-pen');
});

test('Swedish and Icelandic patterns hyphenate long compounds', async () => {
  await loadHyphenationLanguages(['sv-SE', 'is-IS']);
  expect(hyphenated(hyphenatorForLanguage('sv')!, 'försäkringsbolaget')).toBe(
    'för-säk-rings-bo-la-get'
  );
  expect(hyphenated(hyphenatorForLanguage('is')!, 'vinnumarkaðurinn')).toBe('vinnu-mark-að-ur-inn');
});

test('each pattern module keeps its license notice in a comment that the minified build keeps', () => {
  for (const language of ['de', 'da', 'no', 'sv', 'is']) {
    const source = readFileSync(
      new URL(`../hyphenation/patterns/${language}.ts`, import.meta.url),
      'utf8'
    );
    // A `/*!` comment is a legal comment: the minifier keeps it in the chunk of the module.
    expect(source.startsWith('/*!')).toBe(true);
    const notice = source.slice(0, source.indexOf('*/'));
    expect(notice).toContain('Copyright');
    expect(notice).toContain('License:');
    if (language === 'de' || language === 'da') expect(notice).toContain('Permission is hereby');
    if (language === 'no') expect(notice).toContain('this notice are preserved');
    // Files under the LaTeX Project Public License say that they are changed copies.
    if (language === 'sv' || language === 'is') expect(notice).toContain('changed copy');
  }
});
