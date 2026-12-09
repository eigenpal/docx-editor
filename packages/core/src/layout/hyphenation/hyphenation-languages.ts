// The hyphenation points of each language, from a provider that a capability package installs.
//
// `w:lang` (ECMA-376 Part 1, §17.3.2.20, `CT_Language`) names the language of a run as an
// `ST_Lang` tag (§22.9.2.6). Layout asks for a language with `hyphenatorForLanguage`. Without
// an installed provider, or for a language the provider does not support, the answer is
// `undefined`, and the text keeps its words whole. The engine holds no pattern data.
//
// The first request for a supported language starts its load and answers `undefined`. When the
// load ends, `onHyphenationPatternsLoaded` listeners run, and the editor lays the document out
// again. An export awaits `hyphenationPatternsLoading` after a pass and lays out again. The load
// revision is in the layout producer of a document that hyphenates (`pass-producer.ts`), so no
// cached break from before the load is used again.

/** The hyphenation points of words in one language. @internal */
export interface Hyphenator {
  /**
   * The offsets in `word` where a hyphen may break it, in increasing order. `word` is the
   * letters of one word. An offset `n` breaks the word between `word[n - 1]` and `word[n]`.
   */
  points(word: string): readonly number[];
}

/**
 * The hyphenation data that a capability package gives the engine. Install it with
 * `installHyphenationProvider`. @internal
 */
export interface HyphenationProvider {
  /**
   * The pattern set for the language tag `tag`, such as `de` for `de-AT`, or undefined when the
   * provider does not support the language. Tags that share patterns name the same set.
   */
  readonly patternSetOf: (tag: string) => string | undefined;
  /** Load one pattern set that `patternSetOf` named. */
  readonly load: (patternSet: string) => Promise<Hyphenator>;
}

let provider: HyphenationProvider | null = null;
/** Changes with each provider, so a load that the previous provider started is ignored. */
let generation = 0;
const loaded = new Map<string, Hyphenator>();
const loading = new Map<string, Promise<void>>();
const failed = new Set<string>();
const listeners = new Set<() => void>();
let revision = 0;

function notify(): void {
  revision += 1;
  for (const listener of [...listeners]) listener();
}

/**
 * Install the hyphenation provider for every editor and export in this process. Installing the
 * same provider again changes nothing. A new provider, or `null`, drops the loaded patterns,
 * and open documents that hyphenate lay out again. @internal
 */
export function installHyphenationProvider(next: HyphenationProvider | null): void {
  if (next === provider) return;
  provider = next;
  generation += 1;
  loaded.clear();
  loading.clear();
  failed.clear();
  notify();
}

/** Whether a hyphenation provider is installed. @internal */
export function hyphenationProviderInstalled(): boolean {
  return provider !== null;
}

/** The pattern set for a language tag such as `de-DE`, or undefined when none is available. */
function patternSetOf(tag: string | null | undefined): string | undefined {
  if (!tag || !provider) return undefined;
  return provider.patternSetOf(tag);
}

function load(key: string): Promise<void> {
  const pending = loading.get(key);
  if (pending) return pending;
  const source = provider!;
  const started = generation;
  // The executor runs `load` at once and turns an exception that it throws into a rejection.
  const promise = new Promise<Hyphenator>((resolve) => resolve(source.load(key)))
    .then((hyphenator) => {
      if (started !== generation) return;
      loaded.set(key, hyphenator);
      notify();
    })
    .catch(() => {
      // A load that fails leaves the language unhyphenated. Layout does not ask for it again,
      // so a failed load cannot repeat on every layout pass. `loadHyphenationLanguages` tries
      // again.
      if (started === generation) failed.add(key);
    })
    .finally(() => {
      if (loading.get(key) === promise) loading.delete(key);
    });
  loading.set(key, promise);
  return promise;
}

/** Whether the installed provider supports the language tag `tag`. @internal */
export function supportsHyphenationLanguage(tag: string | null | undefined): boolean {
  return patternSetOf(tag) !== undefined;
}

/**
 * The hyphenator for the language tag `tag`, or undefined when its patterns are not loaded.
 * The first request for a supported language starts its load. @internal
 */
export function hyphenatorForLanguage(tag: string | null | undefined): Hyphenator | undefined {
  const key = patternSetOf(tag);
  if (key === undefined) return undefined;
  const hyphenator = loaded.get(key);
  if (!hyphenator && !failed.has(key)) void load(key);
  return hyphenator;
}

/** Load the patterns of each supported language among `tags`. Others are ignored. @internal */
export async function loadHyphenationLanguages(
  tags: Iterable<string | null | undefined>
): Promise<void> {
  const keys = new Set<string>();
  for (const tag of tags) {
    const key = patternSetOf(tag);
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
 * Give up the loads in flight, for a host that cannot wait longer. Their languages count as
 * failed, so layout keeps those words whole and does not wait for them again, until
 * `loadHyphenationLanguages` asks for them. A load that still arrives is used. @internal
 */
export function abandonHyphenationLoads(): void {
  for (const key of loading.keys()) failed.add(key);
  loading.clear();
}

/**
 * Changes each time the patterns of a language load or the provider changes. A cached paragraph
 * break keys on it, so a break made before the patterns arrived is not reused. @internal
 */
export function hyphenationPatternsRevision(): number {
  return revision;
}

/**
 * Call `listener` each time the patterns of a language load or the provider changes. Returns
 * the unsubscribe. @internal
 */
export function onHyphenationPatternsLoaded(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** @internal The number of listeners, so a test can see that a destroyed editor left. */
export function hyphenationListenerCountForTest(): number {
  return listeners.size;
}

/** @internal Forget the loaded patterns of `tag`, so a test sees its first load again. */
export function forgetHyphenationLanguageForTest(tag: string): void {
  const key = patternSetOf(tag);
  if (key !== undefined) loaded.delete(key);
}
