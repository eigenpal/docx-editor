// A repeated w:p (CT_P, ECMA-376 Part 1, 17.3.1.22) can take a copy of the frozen break of an
// equal paragraph. The lines of the copy then share their span lists with the lines of the
// source. Only such a span list can give two lines one alignment, so only for it does body line
// placement keep an alignment that another line can copy. A span list that no copy shares
// costs one failed lookup, and nothing is stored for it.
import type { PendingLine } from './pending-line.ts';
import type { StyleSpanRecord } from './semantic-records.ts';

const sources = new WeakMap<readonly StyleSpanRecord[], PendingLine>();

/**
 * Record that a copy of `source` shares its span list. The first source of a span list stays,
 * as long as the span list lives. The source owns that span list, so this keeps it no longer
 * than a copy of it lives.
 */
export function shareSpanList(source: PendingLine): void {
  if (!sources.has(source.spans)) sources.set(source.spans, source);
}

/** The line whose span list a copy shares with `spans`, or undefined when none shares it. */
export function sharedSpanListSource(spans: readonly StyleSpanRecord[]): PendingLine | undefined {
  return sources.get(spans);
}
