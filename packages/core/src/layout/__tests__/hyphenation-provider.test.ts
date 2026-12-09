// The hyphenation provider hook: the engine holds no pattern data, loads a language on first
// use from the installed provider, and lays out again when a load ends or the provider changes.
// The run language is `w:lang` (ECMA-376 Part 1, §17.3.2.20, `CT_Language`).
import { afterEach, expect, test } from 'bun:test';
import {
  forgetHyphenationLanguageForTest,
  hyphenationPatternsLoading,
  hyphenationPatternsRevision,
  hyphenatorForLanguage,
  installHyphenationProvider,
  loadHyphenationLanguages,
  onHyphenationPatternsLoaded,
  recordHyphenationRequests,
  supportsHyphenationLanguage,
  type HyphenationProvider,
} from '../hyphenation/hyphenation-languages.ts';
import { testHyphenationLoads, testHyphenationProvider } from './hyphenation-test-provider.ts';

afterEach(() => installHyphenationProvider(null));

test('without a provider no language hyphenates and nothing loads', () => {
  installHyphenationProvider(null);
  expect(supportsHyphenationLanguage('de-DE')).toBe(false);
  expect(hyphenatorForLanguage('de-DE')).toBeUndefined();
  expect(hyphenationPatternsLoading()).toBeNull();
});

test('a supported language loads on first use and notifies listeners', async () => {
  installHyphenationProvider(testHyphenationProvider);
  expect(supportsHyphenationLanguage('de-AT')).toBe(true);
  expect(supportsHyphenationLanguage('nn-NO')).toBe(true);
  expect(supportsHyphenationLanguage('fi-FI')).toBe(false);
  expect(supportsHyphenationLanguage(null)).toBe(false);
  expect(hyphenatorForLanguage('fr-FR')).toBeUndefined();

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
  expect(hyphenatorForLanguage('da-DK')!.points('arbejdsmarkedet')).toEqual([2, 7, 10, 12]);
});

test('tags that share a pattern set load it once', async () => {
  installHyphenationProvider(testHyphenationProvider);
  const before = testHyphenationLoads.count;
  await loadHyphenationLanguages(['nb-NO', 'nn-NO', 'no']);
  expect(testHyphenationLoads.count).toBe(before + 1);
  forgetHyphenationLanguageForTest('nb');
  expect(hyphenatorForLanguage('nn')).toBeUndefined();
});

test('installing the same provider again keeps its loaded patterns', async () => {
  installHyphenationProvider(testHyphenationProvider);
  await loadHyphenationLanguages(['de-DE']);
  const revision = hyphenationPatternsRevision();
  installHyphenationProvider(testHyphenationProvider);
  expect(hyphenationPatternsRevision()).toBe(revision);
  expect(hyphenatorForLanguage('de-DE')).toBeDefined();
});

test('a new provider drops the old patterns and ignores a load the old one started', async () => {
  let release!: () => void;
  const slow: HyphenationProvider = {
    patternSetOf: () => 'slow',
    load: () =>
      new Promise((resolve) => {
        release = () => resolve({ points: () => [1] });
      }),
  };
  installHyphenationProvider(slow);
  expect(hyphenatorForLanguage('de-DE')).toBeUndefined();
  let notified = 0;
  const stop = onHyphenationPatternsLoaded(() => (notified += 1));
  installHyphenationProvider(testHyphenationProvider);
  expect(notified).toBe(1);
  expect(hyphenationPatternsLoading()).toBeNull();
  release();
  await Promise.resolve();
  await Promise.resolve();
  stop();
  expect(notified).toBe(1);
  expect(hyphenatorForLanguage('de-DE')).toBeUndefined();
  await hyphenationPatternsLoading();
  expect(hyphenatorForLanguage('de-DE')!.points('silbentrennung')).toEqual([3, 6, 10]);
});

test('a failed load is not retried by layout, but an explicit load tries again', async () => {
  let attempts = 0;
  const flaky: HyphenationProvider = {
    patternSetOf: () => 'flaky',
    load: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('offline');
      return { points: () => [2] };
    },
  };
  installHyphenationProvider(flaky);
  expect(hyphenatorForLanguage('de')).toBeUndefined();
  await hyphenationPatternsLoading();
  expect(hyphenatorForLanguage('de')).toBeUndefined();
  expect(hyphenationPatternsLoading()).toBeNull();
  expect(attempts).toBe(1);
  await loadHyphenationLanguages(['de']);
  expect(attempts).toBe(2);
  expect(hyphenatorForLanguage('de')!.points('abcd')).toEqual([2]);
});

test('loadHyphenationLanguages starts a load again that never settled', async () => {
  let calls = 0;
  const provider: HyphenationProvider = {
    patternSetOf: (tag) => (tag.toLowerCase().startsWith('de') ? 'de' : undefined),
    load: () => {
      calls += 1;
      return calls === 1 ? new Promise(() => {}) : testHyphenationProvider.load('de');
    },
  };
  installHyphenationProvider(provider);
  expect(hyphenatorForLanguage('de-DE')).toBeUndefined();
  expect(hyphenationPatternsLoading()).not.toBeNull();
  await loadHyphenationLanguages(['de-DE']);
  expect(calls).toBe(2);
  expect(hyphenatorForLanguage('de-DE')?.points('Silbentrennung')).toEqual([3, 6, 10]);
  expect(hyphenationPatternsLoading()).toBeNull();
});

test('recordHyphenationRequests lists the pattern sets that layout asked for', () => {
  installHyphenationProvider(testHyphenationProvider);
  const requested = new Set<string>();
  recordHyphenationRequests(requested, () => {
    hyphenatorForLanguage('nb-NO');
    hyphenatorForLanguage('fr-FR');
  });
  hyphenatorForLanguage('de-DE');
  expect([...requested]).toEqual(['no']);
});
