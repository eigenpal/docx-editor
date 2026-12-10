/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The hyphenation patterns of each supported language, each loaded only when a document needs it.
//
// `w:lang` (ECMA-376 Part 1, §17.3.2.20, `CT_Language`) names the language of a run as an
// `ST_Lang` tag (§22.9.2.6). The engine asks this provider for the pattern set of a tag. Each
// language is a separate file, so a browser downloads only the languages that its documents use.
//
// The entry ships as ESM and as CJS, like the rest of the package. The CJS build of
// `@docx-editor.dev/docx-to-pdf` requires this entry, and Node 20.16 cannot require an ES module.
// The pattern data ships once, as one ES module per language in `dist/hyphenation/patterns/`,
// which both builds load with a dynamic `import()`: a CJS file can import an ES module. The data
// modules import nothing, so no second copy of core loads with them.
//
// The pattern data is third-party data under its own licenses. Each JSON file holds its
// copyright and license text, `packages/pro/licenses/hyphenation.md` collects the notices, and
// `packages/pro/vendor/hyphenation/` holds the unchanged source files. The EigenPal Pro License
// does not apply to the data.

import type { HyphenationProvider } from '@docx-editor.dev/core/layout';
import { createHyphenator, type HyphenationPatternData } from './liang-hyphenator.ts';

type PatternModule = { readonly default: HyphenationPatternData };

/**
 * One loader for each pattern file. The build replaces each path with the data module in
 * `dist/hyphenation/patterns/` (see `packages/pro/tsup.config.ts`).
 */
const LOADERS = {
  de: () => import('./patterns/de.json'),
  da: () => import('./patterns/da.json'),
  no: () => import('./patterns/no.json'),
} satisfies Record<string, () => Promise<PatternModule>>;

type PatternSet = keyof typeof LOADERS;

/** The bundled pattern sets, one for each entry of `packages/pro/vendor/hyphenation/sources.json`. @internal */
export const BUNDLED_PATTERN_SETS: readonly string[] = Object.freeze(Object.keys(LOADERS));

/** The pattern set for each primary language subtag. Norwegian Bokmål and Nynorsk share one. */
const PATTERNS_OF_LANGUAGE: Readonly<Record<string, PatternSet>> = {
  da: 'da',
  de: 'de',
  nb: 'no',
  nn: 'no',
  no: 'no',
};

/**
 * The primary language subtags that the module bundles patterns for: Danish, German, and
 * Norwegian (`nb`, `nn`, and `no`). Add other languages with the `patterns` option of
 * `installHyphenation` or `hyphenationModule`. A run whose `w:lang` names a language without
 * patterns keeps its words whole.
 *
 * @public
 */
export const HYPHENATION_LANGUAGES: readonly string[] = Object.freeze(
  Object.keys(PATTERNS_OF_LANGUAGE)
);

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

/** A primary language subtag, such as `sv` or `fi`. */
const PRIMARY_SUBTAG = /^[a-z]{2,3}$/;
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

/** The primary language subtag of a tag such as `de-AT`. */
const primaryOf = (tag: string) => tag.split(/[-_]/, 1)[0]!.toLowerCase();

/**
 * A provider with the bundled languages, and the languages in `languages`, which replace a
 * bundled language with the same primary subtag.
 */
function createProvider(
  languages: Readonly<Record<string, HyphenationLanguageLoader>> = {}
): HyphenationProvider {
  const custom = new Map<string, HyphenationLanguageLoader>();
  for (const [subtag, loader] of Object.entries(languages)) {
    const key = subtag.toLowerCase();
    if (!PRIMARY_SUBTAG.test(key))
      throw new TypeError(
        `Invalid hyphenation language "${subtag}": use a primary subtag, such as "sv"`
      );
    if (typeof loader !== 'function')
      throw new TypeError(`The hyphenation language "${subtag}" needs a loader function`);
    custom.set(key, loader);
  }
  return Object.freeze({
    patternSetOf(tag: string) {
      const primary = primaryOf(tag);
      if (custom.has(primary)) return `custom:${primary}`;
      return Object.hasOwn(PATTERNS_OF_LANGUAGE, primary)
        ? PATTERNS_OF_LANGUAGE[primary]
        : undefined;
    },
    async load(patternSet: string) {
      const supplied = patternSet.startsWith('custom:')
        ? custom.get(patternSet.slice(7))
        : undefined;
      if (supplied) return createHyphenator(patternDataOf(await supplied()));
      if (!Object.hasOwn(LOADERS, patternSet)) throw new Error(`No patterns for ${patternSet}`);
      return createHyphenator(patternDataOf(await LOADERS[patternSet as PatternSet]()));
    },
  });
}

/** The provider with the bundled languages only. */
export const hyphenationProvider: HyphenationProvider = createProvider();

/** One provider for each `languages` object, so that the same options install once. */
const providers = new WeakMap<object, HyphenationProvider>();

/** The provider for `languages`, or the bundled provider when there are none. */
export function hyphenationProviderFor(
  languages: Readonly<Record<string, HyphenationLanguageLoader>> | undefined
): HyphenationProvider {
  if (!languages) return hyphenationProvider;
  let provider = providers.get(languages);
  if (!provider) {
    provider = createProvider(languages);
    providers.set(languages, provider);
  }
  return provider;
}
