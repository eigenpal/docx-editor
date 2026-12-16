// Per-page layout contexts of one header or footer story, bounded and least recently used.

/** A least-recently-used map with a bound that can only grow. */
export function createBoundedContextCache<T>(maxEntries: number): {
  get(key: string): T | undefined;
  set(key: string, value: T): void;
  /** Raise the bound; it never shrinks, so entries already held are never dropped by it. */
  growTo(size: number): void;
  readonly size: number;
} {
  let capacity = Math.max(1, Math.floor(maxEntries));
  const entries = new Map<string, T>();
  return {
    growTo(size) {
      if (Number.isFinite(size) && size > capacity) capacity = Math.floor(size);
    },
    get(key) {
      const value = entries.get(key);
      if (value === undefined) return undefined;
      entries.delete(key);
      entries.set(key, value);
      return value;
    },
    set(key, value) {
      if (entries.has(key)) entries.delete(key);
      entries.set(key, value);
      while (entries.size > capacity) {
        const oldest = entries.keys().next();
        if (oldest.done) break;
        entries.delete(oldest.value);
      }
    },
    get size() {
      return entries.size;
    },
  };
}

/**
 * Distinct PAGE-dependent contexts retained before LRU eviction.
 *
 * Finalize stores projected furniture on each page record, so eviction cannot drop published
 * geometry. The bound only prevents the per-story cache from retaining every historical
 * `(pageNumber, pageCount)` pair across edits.
 *
 * When the caller does not pass its own bound, this is the floor, and the bound grows with the
 * document: see {@link HF_PAGE_CONTEXTS_PER_PAGE}.
 */
export const DEFAULT_MAX_HF_PAGE_CONTEXT_ENTRIES = 128;

/**
 * Contexts the default bound keeps per page of the highest page number the story has served.
 *
 * The cache must hold one pass's working set. A footer with PAGE and NUMPAGES asks for two
 * contexts per page it lands on (the provisional page count while the pass runs, then the final
 * one), and a shared footer lands on every page. At a fixed 128, a 500-page document evicted
 * each context before the next keystroke asked for it again, so every keystroke re-laid the
 * footer hundreds of times. Sizing by page number keeps a short document's cache as small as
 * before; the third slot per page leaves room for the previous page count after an edit.
 */
const HF_PAGE_CONTEXTS_PER_PAGE = 3;

/** The adaptive bound's ceiling, so a hostile page count cannot size the cache. */
const MAX_ADAPTIVE_HF_PAGE_CONTEXT_ENTRIES = 4096;

// Only a story with page fields needs contexts for every page. An anchored
// drawing can key by page number too, but keeps the smaller fixed bound.
export function createStoryContextCache<T>(maxEntries: number | undefined, pageFields: boolean) {
  const cache = createBoundedContextCache<T>(maxEntries ?? DEFAULT_MAX_HF_PAGE_CONTEXT_ENTRIES);
  return {
    get(token: string, pageNumber: number) {
      const known = cache.get(token);
      if (known === undefined && maxEntries === undefined && pageFields) {
        cache.growTo(
          Math.min(MAX_ADAPTIVE_HF_PAGE_CONTEXT_ENTRIES, pageNumber * HF_PAGE_CONTEXTS_PER_PAGE)
        );
      }
      return known;
    },
    set: cache.set,
  };
}
