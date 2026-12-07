// The hyphenation patterns of each supported language, loaded only when a document needs them.
//
// `w:lang` (ECMA-376 Part 1, §17.3.2.20, `CT_Language`) names the language of a run as an
// `ST_Lang` tag (§22.9.2.6). Layout asks for a language with `hyphenatorForLanguage`. The
// first request starts the import of its pattern module and answers `undefined`, so the text
// keeps its words whole. When the module arrives, `onHyphenationPatternsLoaded` listeners run,
// and the editor lays the document out again. An export awaits `hyphenationPatternsLoading`
// after a pass and lays out again. The load revision is in the layout producer of a document
// that hyphenates (`pass-producer.ts`), so no cached break from before the load is used again.
//
// The license of each pattern file is in `packages/core/licenses/hyphenation-patterns.md`.

import {
  createHyphenator,
  type HyphenationPatternData,
  type Hyphenator,
} from './liang-hyphenator.ts';

type PatternModule = { readonly default: HyphenationPatternData };

/** One loader for each pattern module. Each import is a separate chunk of the build. */
const LOADERS = {
  de: () => import('./patterns/de.ts'),
  da: () => import('./patterns/da.ts'),
  no: () => import('./patterns/no.ts'),
  sv: () => import('./patterns/sv.ts'),
  is: () => import('./patterns/is.ts'),
} satisfies Record<string, () => Promise<PatternModule>>;

type PatternKey = keyof typeof LOADERS;

/** The pattern module for each primary language subtag. Norwegian Bokmål and Nynorsk share one. */
const PATTERNS_OF_LANGUAGE: Readonly<Record<string, PatternKey>> = {
  de: 'de',
  da: 'da',
  no: 'no',
  nb: 'no',
  nn: 'no',
  sv: 'sv',
  is: 'is',
};

const loaded = new Map<PatternKey, Hyphenator>();
const loading = new Map<PatternKey, Promise<void>>();
const failed = new Set<PatternKey>();
const listeners = new Set<() => void>();
let revision = 0;

/** The pattern module for a language tag such as `de-DE`, or undefined when none is bundled. */
function patternKeyOf(tag: string | null | undefined): PatternKey | undefined {
  if (!tag) return undefined;
  const primary = tag.split(/[-_]/, 1)[0]!.toLowerCase();
  return Object.hasOwn(PATTERNS_OF_LANGUAGE, primary) ? PATTERNS_OF_LANGUAGE[primary] : undefined;
}

/** A bundler can wrap the default export of a CommonJS chunk once more. */
function patternDataOf(module: PatternModule): HyphenationPatternData {
  const data = module.default as HyphenationPatternData & { default?: HyphenationPatternData };
  return typeof data.patterns === 'string' ? data : data.default!;
}

function load(key: PatternKey): Promise<void> {
  const pending = loading.get(key);
  if (pending) return pending;
  const promise = LOADERS[key]()
    .then((module) => {
      loaded.set(key, createHyphenator(patternDataOf(module)));
      revision += 1;
      for (const listener of [...listeners]) listener();
    })
    .catch(() => {
      // A chunk that fails to load leaves the language unhyphenated. Layout does not ask for it
      // again, so a failed load cannot repeat on every layout pass. `loadHyphenationLanguages`
      // tries again.
      failed.add(key);
    })
    .finally(() => loading.delete(key));
  loading.set(key, promise);
  return promise;
}

/** Whether patterns for the language tag `tag` are bundled. @internal */
export function supportsHyphenationLanguage(tag: string | null | undefined): boolean {
  return patternKeyOf(tag) !== undefined;
}

/**
 * The hyphenator for the language tag `tag`, or undefined when its patterns are not loaded.
 * The first request for a bundled language starts its load. @internal
 */
export function hyphenatorForLanguage(tag: string | null | undefined): Hyphenator | undefined {
  const key = patternKeyOf(tag);
  if (key === undefined) return undefined;
  const hyphenator = loaded.get(key);
  if (!hyphenator && !failed.has(key)) void load(key);
  return hyphenator;
}

/** Load the patterns of each bundled language among `tags`. Others are ignored. @internal */
export async function loadHyphenationLanguages(
  tags: Iterable<string | null | undefined>
): Promise<void> {
  const keys = new Set<PatternKey>();
  for (const tag of tags) {
    const key = patternKeyOf(tag);
    if (key !== undefined && !loaded.has(key)) keys.add(key);
  }
  for (const key of keys) failed.delete(key);
  await Promise.all([...keys].map(load));
}

/**
 * The loads that layout started and that have not finished, or null when none is in flight. A
 * host that lays out once awaits it and lays out again. @internal
 */
export function hyphenationPatternsLoading(): Promise<void> | null {
  return loading.size === 0 ? null : Promise.all(loading.values()).then(() => undefined);
}

/**
 * Changes each time the patterns of a language load. A cached paragraph break keys on it, so a
 * break made before the patterns arrived is not reused. @internal
 */
export function hyphenationPatternsRevision(): number {
  return revision;
}

/** Call `listener` each time the patterns of a language load. Returns the unsubscribe. @internal */
export function onHyphenationPatternsLoaded(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** @internal Forget the loaded patterns of `tag`, so a test sees its first load again. */
export function forgetHyphenationLanguageForTest(tag: string): void {
  const key = patternKeyOf(tag);
  if (key !== undefined) loaded.delete(key);
}
