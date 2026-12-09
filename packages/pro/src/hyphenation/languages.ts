/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The hyphenation patterns of each supported language, each loaded only when a document needs it.
//
// `w:lang` (ECMA-376 Part 1, §17.3.2.20, `CT_Language`) names the language of a run as an
// `ST_Lang` tag (§22.9.2.6). The engine asks this provider for the pattern set of a tag. Each
// pattern module is a separate chunk of the build, so a browser downloads only the languages
// that its documents use.
//
// The entry and its pattern chunks ship as ESM and as CJS, like the rest of the package. The CJS
// build of `@docx-editor.dev/docx-to-pdf` requires this entry, and Node 20.16 cannot require an
// ES module. An ESM-only entry in a CJS host would also load the ESM copy of core next to the
// CJS copy, and the provider would install into the copy that layout does not read.
//
// The pattern data is third-party data under its own licenses, listed in
// `packages/pro/licenses/hyphenation.md`. The EigenPal Pro License does not apply to it.

import type { HyphenationProvider } from '@docx-editor.dev/core/layout';
import { createHyphenator, type HyphenationPatternData } from './liang-hyphenator.ts';

type PatternModule = { readonly default: HyphenationPatternData };

/** One loader for each pattern module. */
const LOADERS = {
  de: () => import('./patterns/de.ts'),
  da: () => import('./patterns/da.ts'),
  no: () => import('./patterns/no.ts'),
} satisfies Record<string, () => Promise<PatternModule>>;

type PatternSet = keyof typeof LOADERS;

/** The pattern set for each primary language subtag. Norwegian Bokmål and Nynorsk share one. */
const PATTERNS_OF_LANGUAGE: Readonly<Record<string, PatternSet>> = {
  da: 'da',
  de: 'de',
  nb: 'no',
  nn: 'no',
  no: 'no',
};

/**
 * The primary language subtags that automatic hyphenation supports: Danish, German, and
 * Norwegian (`nb`, `nn`, and `no`). A run whose `w:lang` names another language keeps its
 * words whole.
 *
 * @public
 */
export const HYPHENATION_LANGUAGES: readonly string[] = Object.freeze(
  Object.keys(PATTERNS_OF_LANGUAGE)
);

/** A bundler can wrap the default export of a CommonJS chunk once more. */
function patternDataOf(module: PatternModule): HyphenationPatternData {
  const data = module.default as HyphenationPatternData & { default?: HyphenationPatternData };
  return typeof data.patterns === 'string' ? data : data.default!;
}

/** The pattern set of a language tag such as `de-AT`, or undefined when none is bundled. */
function patternSetOf(tag: string): PatternSet | undefined {
  const primary = tag.split(/[-_]/, 1)[0]!.toLowerCase();
  return Object.hasOwn(PATTERNS_OF_LANGUAGE, primary) ? PATTERNS_OF_LANGUAGE[primary] : undefined;
}

/** The provider that `installHyphenation` gives the engine. */
export const hyphenationProvider: HyphenationProvider = Object.freeze({
  patternSetOf,
  async load(patternSet: string) {
    if (!Object.hasOwn(LOADERS, patternSet)) throw new Error(`No patterns for ${patternSet}`);
    const module = await LOADERS[patternSet as PatternSet]();
    return createHyphenator(patternDataOf(module));
  },
});
