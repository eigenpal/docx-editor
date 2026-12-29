/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Languages that a host supplies to the hyphenation module. A supplied language adds patterns
// for a run language (`w:lang`, ECMA-376 Part 1, §17.3.2.20, `CT_Language`), and nothing else. The
// tag is an `ST_Lang` value (§22.9.2.6), which the schema does not restrict.
import { expect, test } from 'bun:test';
import { hyphenationProviderFor } from '../languages.ts';

const SUPPLIED = { leftMin: 2, rightMin: 2, patterns: 'a1b', exceptions: 'kö-ket' };

test('a supplied language hyphenates, and a module default export also works', async () => {
  const languages = { sv: () => ({ default: SUPPLIED }), fi: async () => SUPPLIED };
  const provider = hyphenationProviderFor(languages);
  expect(provider.patternSetOf('sv-SE')).toBeString();
  // A language without a loader has no pattern set: its words stay whole.
  expect(provider.patternSetOf('de-DE')).toBeUndefined();
  expect((await provider.load(provider.patternSetOf('sv')!)).points('xxabyy')).toEqual([3]);
  expect((await provider.load(provider.patternSetOf('fi')!)).points('Köket')).toEqual([2]);
  // The same object gives the same provider, so installing the same options again is harmless.
  expect(hyphenationProviderFor(languages)).toBe(provider);
});

test('a supplied language key ignores letter case', async () => {
  const provider = hyphenationProviderFor({ DE: () => SUPPLIED });
  expect(provider.patternSetOf('de-AT')).toBeString();
  expect((await provider.load(provider.patternSetOf('de')!)).points('Silbentrennung')).toEqual([]);
});

/** A provider with one loader for each key, and the key whose loader a tag selects. */
function selectionOf(...keys: string[]) {
  const provider = hyphenationProviderFor(
    Object.fromEntries(keys.map((key) => [key, () => SUPPLIED]))
  );
  const keyOfSet = new Map(keys.map((key) => [provider.patternSetOf(key), key]));
  expect(keyOfSet.size).toBe(keys.length);
  return (tag: string) => {
    const patternSet = provider.patternSetOf(tag);
    return patternSet && keyOfSet.get(patternSet);
  };
}

test('the longest supplied tag wins, and the primary language is the fallback', () => {
  const select = selectionOf('en', 'en-GB', 'sr', 'sr-Latn', 'sr-Latn-RS', 'es-419');
  for (const [tag, key] of [
    ['en', 'en'],
    ['en-US', 'en'],
    ['en-GB', 'en-GB'],
    ['EN-gb', 'en-GB'],
    // A variant or an extension after the region keeps the regional patterns.
    ['en-GB-oxendict', 'en-GB'],
    ['en-GB-u-ca-gregory', 'en-GB'],
    // A subtag matches as a whole only.
    ['en-GBX', 'en'],
    ['eng', undefined],
    ['sr-Cyrl-RS', 'sr'],
    ['sr-Latn', 'sr-Latn'],
    ['sr-Latn-ME', 'sr-Latn'],
    ['sr-latn-rs', 'sr-Latn-RS'],
    // A region without its script does not name the script.
    ['sr-RS', 'sr'],
    // A regional key alone serves neither its primary language nor another region.
    ['es-419', 'es-419'],
    ['es', undefined],
    ['es-ES', undefined],
    ['fr-FR', undefined],
  ] as const)
    expect([tag, select(tag)]).toEqual([tag, key]);
});

test('separators and long values in a recorded tag are safe', () => {
  const select = selectionOf('en', 'en-GB', 'sgn-Latn-419');
  for (const [tag, key] of [
    ['en_GB', 'en-GB'],
    ['en_GB_tradnl', 'en-GB'],
    ['en-GB-', 'en-GB'],
    ['en--GB', 'en'],
    ['en-', 'en'],
    ['-en', undefined],
    ['', undefined],
    ['-', undefined],
    ['constructor', undefined],
    ['__proto__', undefined],
    // The longest key matches as a whole, and a longer last subtag does not.
    ['sgn-Latn-419', 'sgn-Latn-419'],
    ['sgn-Latn-419-x-a', 'sgn-Latn-419'],
    ['sgn-Latn-4190', undefined],
    [`en-GB-${'a-'.repeat(200_000)}`, 'en-GB'],
    [`en${'-'.repeat(200_000)}`, 'en'],
    ['e'.repeat(200_000), undefined],
  ] as const)
    expect([tag.slice(0, 20), select(tag)]).toEqual([tag.slice(0, 20), key]);
});

test('regional keys that share a loader share one pattern set', async () => {
  let loads = 0;
  const british = () => (loads++, SUPPLIED);
  const provider = hyphenationProviderFor({
    en: () => SUPPLIED,
    'en-GB': british,
    'en-AU': british,
  });
  const patternSet = provider.patternSetOf('en-GB')!;
  expect(provider.patternSetOf('en-AU')).toBe(patternSet);
  expect(provider.patternSetOf('en-US')).not.toBe(patternSet);
  // A lookup loads nothing.
  expect(loads).toBe(0);
  await provider.load(patternSet);
  expect(loads).toBe(1);
});

test('invalid languages and pattern data are refused', async () => {
  for (const key of ['', 's', 'svenska', 'sv SE', 'sv_SE', 'sv-', 'sv-S', 'sv-SE-Latn', 'sv-SE\n'])
    expect(() => hyphenationProviderFor({ [key]: () => SUPPLIED })).toThrow(/use a language tag/);
  expect(() =>
    hyphenationProviderFor({ 'en-GB': () => SUPPLIED, 'EN-gb': () => SUPPLIED })
  ).toThrow(/given twice/);
  // Keys that differ only in letter case name one language twice.
  expect(() => hyphenationProviderFor({ NB: () => SUPPLIED, nb: () => SUPPLIED })).toThrow(
    /given twice/
  );
  expect(() => hyphenationProviderFor({ __proto__x: () => SUPPLIED })).toThrow();
  expect(() =>
    hyphenationProviderFor({ sv: 'not a function' as unknown as () => typeof SUPPLIED })
  ).toThrow(/loader function/);
  const broken = hyphenationProviderFor({ sv: () => ({ ...SUPPLIED, leftMin: 0 }) });
  await expect(broken.load(broken.patternSetOf('sv')!)).rejects.toThrow(
    /Invalid hyphenation pattern data/
  );
  const empty = hyphenationProviderFor({ sv: () => ({}) as typeof SUPPLIED });
  await expect(empty.load(empty.patternSetOf('sv')!)).rejects.toThrow(
    /Invalid hyphenation pattern data/
  );
});
