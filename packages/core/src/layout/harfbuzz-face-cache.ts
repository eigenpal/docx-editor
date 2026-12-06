// The shaper's bounded cache of open HarfBuzz faces.
//
// An entry's key is a face identity (`hash#faceIndex`), plus `@tag=value` for each axis of a
// variable instance. The instances of one face share its blob, so the byte budget counts the
// face's bytes once, while any of its instances is cached.

/** One cached entry: its key and the byte length of the face it reads. */
export interface FaceCacheEntry {
  readonly identity: string;
  readonly byteLength: number;
}

/** A cache event, for instrumentation. */
export interface FaceCacheEvent {
  readonly kind: 'created' | 'hit' | 'evicted';
  readonly identity: string;
}

/** The face identity of a cache key: the key without its variation instance. */
export const faceOfCacheKey = (identity: string): string => {
  const at = identity.indexOf('@');
  return at < 0 ? identity : identity.slice(0, at);
};

export class HarfBuzzFaceCache<Entry extends FaceCacheEntry> {
  readonly #entries = new Map<string, Entry>();
  /** The cached instances of each face. Its bytes count once while this is above zero. */
  readonly #instances = new Map<string, number>();
  #bytes = 0;

  readonly maxEntries: number;
  readonly maxBytes: number;
  readonly onEvent: ((event: FaceCacheEvent) => void) | undefined;

  constructor(
    maxEntries: number,
    maxBytes: number,
    onEvent: ((event: FaceCacheEvent) => void) | undefined
  ) {
    this.maxEntries = maxEntries;
    this.maxBytes = maxBytes;
    this.onEvent = onEvent;
  }

  /** The cached bytes, each face counted once. */
  get bytes(): number {
    return this.#bytes;
  }

  /** The entry for `identity`, made the most recent. */
  hit(identity: string): Entry | undefined {
    const cached = this.#entries.get(identity);
    if (!cached) return undefined;
    this.#entries.delete(identity);
    this.#entries.set(identity, cached);
    this.onEvent?.(Object.freeze({ kind: 'hit', identity }));
    return cached;
  }

  /** A cached entry of face `face`, at any instance, without changing its recency. */
  sibling(face: string): Entry | undefined {
    for (const [key, entry] of this.#entries) {
      if (key === face || key.startsWith(`${face}@`)) return entry;
    }
    return undefined;
  }

  /**
   * Cache `entry` when its face fits the byte budget, evicting the oldest entries first.
   * Reports `created` in both cases.
   */
  admit(entry: Entry): void {
    if (entry.byteLength <= this.maxBytes) {
      const face = faceOfCacheKey(entry.identity);
      const added = (): number => (this.#instances.has(face) ? 0 : entry.byteLength);
      while (this.#entries.size >= this.maxEntries || this.#bytes + added() > this.maxBytes) {
        const oldest = this.#entries.keys().next().value;
        if (oldest === undefined) break;
        this.#remove(oldest);
        this.onEvent?.(Object.freeze({ kind: 'evicted', identity: oldest }));
      }
      this.#bytes += added();
      this.#instances.set(face, (this.#instances.get(face) ?? 0) + 1);
      this.#entries.set(entry.identity, entry);
    }
    this.onEvent?.(Object.freeze({ kind: 'created', identity: entry.identity }));
  }

  clear(): void {
    this.#entries.clear();
    this.#instances.clear();
    this.#bytes = 0;
  }

  #remove(identity: string): void {
    const entry = this.#entries.get(identity);
    if (!entry) return;
    this.#entries.delete(identity);
    const face = faceOfCacheKey(identity);
    const left = (this.#instances.get(face) ?? 1) - 1;
    if (left > 0) {
      this.#instances.set(face, left);
    } else {
      this.#instances.delete(face);
      this.#bytes -= entry.byteLength;
    }
  }
}
