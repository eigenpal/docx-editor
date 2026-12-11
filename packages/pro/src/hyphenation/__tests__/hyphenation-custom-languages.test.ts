/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Languages that a host supplies to the hyphenation module. A supplied language adds patterns
// for a run language (`w:lang`, ECMA-376 Part 1, §17.3.2.20), and nothing else.
import { expect, test } from 'bun:test';
import { hyphenationProviderFor } from '../languages.ts';

const SUPPLIED = { leftMin: 2, rightMin: 2, patterns: 'a1b', exceptions: 'kö-ket' };

test('a supplied language hyphenates, and a module default export also works', async () => {
  const languages = { sv: () => ({ default: SUPPLIED }), fi: async () => SUPPLIED };
  const provider = hyphenationProviderFor(languages);
  expect(provider.patternSetOf('sv-SE')).toBe('custom:sv');
  // A language without a loader has no pattern set: its words stay whole.
  expect(provider.patternSetOf('de-DE')).toBeUndefined();
  expect((await provider.load('custom:sv')).points('xxabyy')).toEqual([3]);
  expect((await provider.load('custom:fi')).points('Köket')).toEqual([2]);
  // The same object gives the same provider, so installing the same options again is harmless.
  expect(hyphenationProviderFor(languages)).toBe(provider);
});

test('a supplied language key ignores letter case', async () => {
  const provider = hyphenationProviderFor({ DE: () => SUPPLIED });
  expect(provider.patternSetOf('de-AT')).toBe('custom:de');
  expect((await provider.load('custom:de')).points('Silbentrennung')).toEqual([]);
});

test('invalid languages and pattern data are refused', async () => {
  expect(() => hyphenationProviderFor({ 'sv-SE': () => SUPPLIED })).toThrow(/primary subtag/);
  expect(() => hyphenationProviderFor({ __proto__x: () => SUPPLIED })).toThrow();
  expect(() =>
    hyphenationProviderFor({ sv: 'not a function' as unknown as () => typeof SUPPLIED })
  ).toThrow(/loader function/);
  const broken = hyphenationProviderFor({ sv: () => ({ ...SUPPLIED, leftMin: 0 }) });
  await expect(broken.load('custom:sv')).rejects.toThrow(/Invalid hyphenation pattern data/);
  const empty = hyphenationProviderFor({ sv: () => ({}) as typeof SUPPLIED });
  await expect(empty.load('custom:sv')).rejects.toThrow(/Invalid hyphenation pattern data/);
});
