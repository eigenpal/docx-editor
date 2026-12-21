import { sha256FontBytes } from '../store/package/sha256.ts';

// One string per extended flow key across passes. The section prepass extends a block's own
// key with what its neighbours decide (list markers, spacing verdicts, keep chains). Built
// again each pass, every extended key was a new string, so the pass's "unchanged since last
// time" scan compared every such key character by character. Answering the same key, tag and
// value with last pass's string lets that scan stop at the reference.

/**
 * One base key's extensions under one tag. Nearly every key takes one value per pass, so that
 * case is an immutable record: the next pass shares it when it asks for the same value, which
 * keeps a typing pass from allocating one map per list paragraph. A second value in one pass
 * upgrades the slot to a map, so identical base keys with many values stay constant-time.
 */
class FlowKeyRecord {
  constructor(
    readonly value: string,
    readonly extended: string
  ) {}
}
type FlowKeySlot = FlowKeyRecord | Map<string, string>;

/** Extended keys by tag, then base key, then value. */
export type FlowKeyIntern = Map<string, Map<string, FlowKeySlot>>;

function slotValue(slot: FlowKeySlot | undefined, value: string): string | undefined {
  if (slot instanceof FlowKeyRecord) return slot.value === value ? slot.extended : undefined;
  return slot?.get(value);
}

let active: {
  readonly previous: FlowKeyIntern | undefined;
  readonly current: FlowKeyIntern;
} | null = null;

/**
 * Run `build` with {@link extendedFlowKey} answering from `previous` (the last pass's memo),
 * and return its result with this pass's memo, which holds only the keys this pass used.
 */
export function withFlowKeyIntern<T>(
  previous: FlowKeyIntern | undefined,
  build: () => T
): { readonly result: T; readonly intern: FlowKeyIntern } {
  const outer = active;
  const current: FlowKeyIntern = new Map();
  active = { previous, current };
  try {
    return { result: build(), intern: current };
  } finally {
    active = outer;
  }
}

/**
 * `key + tag + value`, as the same string as last pass's when all three are unchanged. The
 * value is a lookup key of its own, not concatenated first: a stored token (a list marker's)
 * is the same string each pass, so it is hashed once rather than copied into a new suffix.
 */
export function extendedFlowKey(key: string, tag: string, value: string): string {
  const state = active;
  if (!state) return key + tag + value;
  let byKey = state.current.get(tag);
  if (!byKey) state.current.set(tag, (byKey = new Map()));
  const slot = byKey.get(key);
  const hit = slotValue(slot, value);
  if (hit !== undefined) return hit;
  const previous = state.previous?.get(tag)?.get(key);
  const extended = slotValue(previous, value) ?? key + tag + value;
  if (slot === undefined) {
    // Share last pass's record when it holds exactly this answer: this pass keeps only what it used.
    const shared = previous instanceof FlowKeyRecord && previous.value === value;
    byKey.set(key, shared ? previous : new FlowKeyRecord(value, extended));
  } else if (slot instanceof FlowKeyRecord) {
    // Never mutate a record: the previous pass may still hold it.
    byKey.set(
      key,
      new Map([
        [slot.value, slot.extended],
        [value, extended],
      ])
    );
  } else {
    slot.set(value, extended);
  }
  return extended;
}

// Keep at most one pass of w:keepNext (CT_OnOff, ECMA-376 Part 1 §17.3.1.15)
// digest inputs. Limit their total length in UTF-16 code units per section.
const MAX_KEEP_DIGEST_TEXT = 256 * 1024;
const digests = new WeakMap<FlowKeyIntern, { values: Map<string, string>; length: number }>();

/**
 * The full input includes the block key and the suffix through all kept
 * tables and paragraphs. Any change along the chain invalidates its heads.
 * Reuse only exact matches, with the same SHA-256 result on every miss.
 */
export function keepChainDigest(value: string, encoder: TextEncoder): string {
  if (value.length <= 256) return value;
  const state = active;
  if (!state || value.length > MAX_KEEP_DIGEST_TEXT)
    return `\0h${sha256FontBytes(encoder.encode(value))}`;
  let current = digests.get(state.current);
  if (!current) {
    current = { values: new Map(), length: 0 };
    digests.set(state.current, current);
  }
  const known = current.values.get(value);
  if (known !== undefined) return known;
  const prior = state.previous && digests.get(state.previous)?.values.get(value);
  const digest = prior ?? `\0h${sha256FontBytes(encoder.encode(value))}`;
  if (current.length + value.length <= MAX_KEEP_DIGEST_TEXT) {
    current.values.set(value, digest);
    current.length += value.length;
  }
  return digest;
}
