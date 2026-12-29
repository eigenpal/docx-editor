/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * The baseline of a compact room: every record the seed wrote, as one compressed value.
 *
 * The value holds the layout, then the seed as a Yjs version 2 update. That encoding keeps
 * strings, IDs and lengths in columns of their own. Most of its strings are node IDs that
 * repeat the start of one a few entries earlier, so the string column names that entry and
 * holds only the rest. Compression then finds little else that repeats.
 */
import * as Y from 'yjs';
import { BaselineError, ByteReader, ByteWriter, deflate, inflateWithin } from './bytes.ts';
import { RoomChange, SeedLayout, structsOf } from './layout.ts';
import { readSeed, refuseUnreadableSeed } from './seed-reader.ts';

// What a baseline can expand to, which bounds the memory of every reader. A document with 200,000
// nodes, the most one can have, has up to 30 MiB of records, and its strings have 33 million
// units. One with 400,000 runs has 67 MiB, with 4.4 million strings: the name of each format is
// one. `seed-reader.ts` bounds what the records hold.
const MAX_LAYOUT_BYTES = 4 * 1024 * 1024;
const MAX_RECORD_BYTES = 96 * 1024 * 1024;
const MAX_STRINGS = 8 * 1024 * 1024;
/** The strings of the seed, in UTF-16 units, once each is whole again. */
const MAX_STRING_UNITS = 64 * 1024 * 1024;

/** The columns of a version 2 update before its rest, and the place of the strings. */
const COLUMNS = 9;
const STRING_COLUMN = 5;
/** How many earlier strings an entry can name. */
const RECENT = 8;

/**
 * The baseline of a document that `layout` divides. Throws when a reader would refuse it.
 */
export function packBaseline(document: Y.Doc, layout: SeedLayout): Uint8Array {
  refuseUnreadableSeed(structsOf(document, layout.seed), layout);
  const seed = new RoomChange((id) => id);
  seed.itemsFrom(document, layout.seed, 0);
  const reader = new ByteReader(Y.convertUpdateFormatV1ToV2(seed.update()));
  const records = new ByteWriter().uint(reader.uint());
  for (let column = 0; column < COLUMNS; column += 1) {
    const bytes = reader.sized();
    records.sized(column === STRING_COLUMN ? shortenStrings(bytes) : bytes);
  }
  const all = records.raw(reader.rest()).done();
  const head = new ByteWriter();
  layout.write(head);
  const places = head.done();
  if (places.length > MAX_LAYOUT_BYTES || all.length > MAX_RECORD_BYTES) {
    throw new BaselineError('too-large');
  }
  return new ByteWriter().sized(deflate(places)).raw(deflate(all)).done();
}

/** Read a baseline into `document`. Throws when it is not one a seed of this format wrote. */
export function unpackBaseline(baseline: Uint8Array, document: Y.Doc): SeedLayout {
  const packed = new ByteReader(baseline);
  const layout = SeedLayout.read(new ByteReader(inflateWithin(packed.sized(), MAX_LAYOUT_BYTES)));
  const reader = new ByteReader(inflateWithin(packed.rest(), MAX_RECORD_BYTES));
  const update = new ByteWriter().uint(reader.uint());
  let nextString = (): string => '';
  for (let column = 0; column < COLUMNS; column += 1) {
    const bytes = reader.sized();
    if (column === STRING_COLUMN) nextString = restoreStrings(bytes);
    update.sized(column === STRING_COLUMN ? NO_STRINGS : bytes);
  }
  readSeed(update.raw(reader.rest()).done(), document, layout, nextString);
  return layout;
}

/** An empty string column: its text, and no lengths. */
const NO_STRINGS = new ByteWriter().uint(0).done();

/** The lengths of the string column: a number, or a negated one and how often it repeats. */
function stringLengths(bytes: Uint8Array): number[] {
  const lengths: number[] = [];
  let at = 0;
  const next = (): number => {
    const byte = bytes[at++];
    if (byte === undefined) throw new BaselineError('truncated');
    return byte;
  };
  /** The rest of a variable-length number after its first bits. */
  const rest = (first: number, scale: number, more: boolean): number => {
    let value = first;
    for (let unit = scale; more; unit *= 128) {
      const byte = next();
      value += (byte & 127) * unit;
      if (value > MAX_STRING_UNITS) throw new BaselineError('too-large');
      more = byte > 127;
    }
    return value;
  };
  while (at < bytes.length) {
    const head = next();
    const length = rest(head & 63, 64, head > 127);
    let count = 1;
    if ((head & 64) > 0) {
      const first = next();
      count = rest(first & 127, 128, first > 127) + 2;
    }
    if (lengths.length + count > MAX_STRINGS) throw new BaselineError('too-large');
    for (let repeat = 0; repeat < count; repeat += 1) lengths.push(length);
  }
  return lengths;
}

/** The string column with each string's start replaced by a reference to an earlier one. */
function shortenStrings(column: Uint8Array): Uint8Array {
  const reader = new ByteReader(column);
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(reader.sized());
  const lengths = reader.rest();
  const recent: string[] = [];
  const references = new ByteWriter();
  const shared = new ByteWriter();
  const kept: string[] = [];
  let at = 0;
  for (const length of stringLengths(lengths)) {
    const value = text.slice(at, at + length);
    at += length;
    let reference = 0;
    let keep = 0;
    for (let back = 0; back < recent.length; back += 1) {
      const earlier = recent[recent.length - 1 - back]!;
      const most = Math.min(earlier.length, value.length);
      let same = 0;
      while (same < most && earlier.charCodeAt(same) === value.charCodeAt(same)) same += 1;
      if (same > keep) [reference, keep] = [back, same];
    }
    // The rest is UTF-8, which cannot hold half of a surrogate pair.
    if (keep > 0 && (value.charCodeAt(keep - 1) & 0xfc00) === 0xd800) keep -= 1;
    references.uint(reference);
    shared.uint(keep);
    kept.push(value.slice(keep));
    recent.push(value);
    if (recent.length > RECENT) recent.shift();
  }
  if (at > MAX_STRING_UNITS) throw new BaselineError('too-large');
  return new ByteWriter()
    .sized(references.done())
    .sized(shared.done())
    .sized(new TextEncoder().encode(kept.join('')))
    .raw(lengths)
    .done();
}

/** Returns what gives the next string of a column that {@link shortenStrings} wrote. */
function restoreStrings(column: Uint8Array): () => string {
  const reader = new ByteReader(column);
  const references = new ByteReader(reader.sized());
  const shared = new ByteReader(reader.sized());
  const kept = new TextDecoder('utf-8', { ignoreBOM: true }).decode(reader.sized());
  const each = stringLengths(reader.rest());
  let units = 0;
  for (const length of each) units += length;
  if (units > MAX_STRING_UNITS) throw new BaselineError('too-large');
  // One array of units: building each string from an earlier one is several times slower.
  const text = new Uint16Array(units);
  const starts = new Float64Array(each.length);
  let from = 0;
  let to = 0;
  each.forEach((length, index) => {
    const earlier = index - 1 - references.uint();
    const keep = shared.uint();
    if (keep > length || (keep > 0 && (earlier < 0 || starts[earlier]! + keep > to))) {
      throw new BaselineError('strings');
    }
    if (keep > 0) text.copyWithin(to, starts[earlier]!, starts[earlier]! + keep);
    for (let unit = keep; unit < length; unit += 1) text[to + unit] = kept.charCodeAt(from++);
    starts[index] = to;
    to += length;
  });
  if (from !== kept.length) throw new BaselineError('strings');
  const whole = new TextDecoder('utf-16le', { ignoreBOM: true }).decode(text);
  let next = 0;
  return () => {
    const length = each[next];
    if (length === undefined) throw new BaselineError('strings');
    const start = starts[next++]!;
    return whole.slice(start, start + length);
  };
}
