/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The hyphenation patterns that a host supplies, each loaded only when a document needs it.
//
// `w:lang` (ECMA-376 Part 1, §17.3.2.20, `CT_Language`) names the language of a run as an
// `ST_Lang` tag (§22.9.2.6). The engine asks this provider for the pattern set of a tag. The
// module holds no pattern data and depends on no pattern package: the host passes a loader for
// each language, so that it decides which data it ships and under which license. A loader that
// returns a dynamic `import()` keeps each language in a chunk of its own.
//
// A key can name a language (`en`) or one regional or script form of it (`en-GB`, `sr-Latn`). The
// longest key that begins the recorded tag wins, and the primary language is the last fallback:
// the lookup scheme of BCP 47, which `ST_Lang` refers to.

import type { HyphenationProvider } from '@docx-editor.dev/core/layout';
import { createHyphenator, type HyphenationPatternData } from './liang-hyphenator.ts';

type PatternModule = { readonly default: HyphenationPatternData };

/**
 * Pattern data for one language, or a module whose default export is that data, such as the
 * result of a dynamic `import()` of a pattern module.
 *
 * @public
 */
export type HyphenationPatternSource =
  HyphenationPatternData | { readonly default: HyphenationPatternData };

/**
 * Loads the patterns of one language that your app supplies. The engine calls it the first time
 * a document needs the language.
 *
 * @public
 */
export type HyphenationLanguageLoader = () =>
  HyphenationPatternSource | Promise<HyphenationPatternSource>;

/**
 * A supplied language: a primary subtag, then an optional script, then an optional region, such as
 * `sv`, `en-GB`, `es-419`, `sr-Latn`, or `sr-Latn-RS`.
 */
const LANGUAGE_KEY = /^[a-z]{2,3}(?:-[a-z]{4})?(?:-(?:[a-z]{2}|\d{3}))?$/i;
/** The length of the longest key that `LANGUAGE_KEY` accepts, such as `sgn-Latn-419`. */
const MAX_KEY_LENGTH = 12;
/** The longest pattern or exception text that a supplied language may have, in characters. */
const MAX_PATTERN_TEXT = 4_000_000;
/** The largest letter count before or after a hyphen that a supplied language may ask for. */
const MAX_HYPHEN_MIN = 10;

/** A bundler can wrap the default export of a CommonJS chunk once more. */
function patternDataOf(source: HyphenationPatternSource): HyphenationPatternData {
  let data: unknown = source;
  for (
    let depth = 0;
    depth < 2 && data && typeof (data as PatternModule).default === 'object';
    depth++
  )
    data = (data as PatternModule).default;
  const candidate = data as Partial<HyphenationPatternData> | null;
  if (
    !candidate ||
    typeof candidate.patterns !== 'string' ||
    typeof candidate.exceptions !== 'string' ||
    candidate.patterns.length > MAX_PATTERN_TEXT ||
    candidate.exceptions.length > MAX_PATTERN_TEXT ||
    !Number.isInteger(candidate.leftMin) ||
    !Number.isInteger(candidate.rightMin) ||
    candidate.leftMin! < 1 ||
    candidate.rightMin! < 1 ||
    candidate.leftMin! > MAX_HYPHEN_MIN ||
    candidate.rightMin! > MAX_HYPHEN_MIN
  )
    throw new TypeError('Invalid hyphenation pattern data');
  return candidate as HyphenationPatternData;
}

/**
 * The pattern set of the longest key that begins `tag` and ends at a subtag boundary. The tag comes
 * from the document, so it can have any length and any characters, and some applications write `_`
 * between subtags. Only the characters that the longest key can match are read.
 */
function longestMatch(setOfKey: ReadonlyMap<string, string>, tag: string): string | undefined {
  // One character more than a key shows whether the last subtag ends there.
  const head = tag
    .slice(0, MAX_KEY_LENGTH + 1)
    .toLowerCase()
    .replaceAll('_', '-');
  for (let end = head.length; end > 0; end = head.lastIndexOf('-', end - 1)) {
    const patternSet = setOfKey.get(head.slice(0, end));
    if (patternSet !== undefined) return patternSet;
  }
  return undefined;
}

/**
 * A provider with the languages in `languages`, keyed by language tag. A tag that no key begins
 * gets no pattern set. Optional hyphens still work.
 */
function createProvider(
  languages: Readonly<Record<string, HyphenationLanguageLoader>>
): HyphenationProvider {
  // One pattern set for each loader: keys that share a loader, such as Norwegian `nb`, `nn`, and
  // `no`, share one set, so the engine builds and holds its patterns once.
  const setOfKey = new Map<string, string>();
  const loaderOfSet = new Map<string, HyphenationLanguageLoader>();
  const setOfLoader = new Map<HyphenationLanguageLoader, string>();
  for (const [tag, loader] of Object.entries(languages)) {
    if (!LANGUAGE_KEY.test(tag))
      throw new TypeError(
        `Invalid hyphenation language "${tag}": use a language tag, such as "sv" or "en-GB"`
      );
    const key = tag.toLowerCase();
    if (typeof loader !== 'function')
      throw new TypeError(`The hyphenation language "${tag}" needs a loader function`);
    let patternSet = setOfLoader.get(loader);
    if (!patternSet) {
      patternSet = `custom:${setOfLoader.size}`;
      setOfLoader.set(loader, patternSet);
      loaderOfSet.set(patternSet, loader);
    }
    if (setOfKey.has(key)) throw new TypeError(`The hyphenation language "${tag}" is given twice`);
    setOfKey.set(key, patternSet);
  }
  return Object.freeze({
    patternSetOf(tag: string) {
      return longestMatch(setOfKey, tag);
    },
    async load(patternSet: string) {
      const supplied = loaderOfSet.get(patternSet);
      if (!supplied) throw new Error(`No patterns for ${patternSet}`);
      return createHyphenator(patternDataOf(await supplied()));
    },
  });
}

/** One provider for each `languages` object, so that the same options install once. */
const providers = new WeakMap<object, HyphenationProvider>();

/** The provider for `languages`. */
export function hyphenationProviderFor(
  languages: Readonly<Record<string, HyphenationLanguageLoader>>
): HyphenationProvider {
  let provider = providers.get(languages);
  if (!provider) {
    provider = createProvider(languages);
    providers.set(languages, provider);
  }
  return provider;
}
