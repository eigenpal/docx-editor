/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Which of the paragraphs that hold a moved copy of one character shows it.
 *
 * Two peers that split one paragraph at once each copy the tail after their own split point,
 * so the text after both points has a copy in both new paragraphs. The paragraph whose split
 * fell later holds the text after both points, and shows it. Document order told that only
 * while the two paragraphs stood where their splits put them: a peer that later moved the
 * paragraph with the earlier split below the other one made it show the other one's text
 * too, and left the other one empty.
 *
 * So where each holder's copy starts decides first. For a character of a live paragraph text,
 * the source, each holder's key is the place in the source of the first character the holder
 * holds a moved copy of, deleted or not, that the source holds too: as its own character, or
 * as a copy it holds itself, as a paragraph split off a split paragraph does. The copy whose
 * key stands later in the source shows, as a later split point does. A join copies a
 * paragraph from its start, so its key is that start, also when the joined paragraph begins
 * with copies of another text. A deleted copy keeps its identity and its mark, and a block
 * move changes no text, so the keys stay while peers edit and move the paragraphs. Document
 * order decides between holders with the same key. A holder with no key gives way to one
 * with a key.
 *
 * A paragraph also takes along text that it only shows (`adoptFollowingText`), and such a copy
 * names the character it stood after. A split or a join can later move that text on, so a
 * holder that only took a character along gives way to one that moved it. Of two that only took
 * it along, one that no longer holds the character it stood after gives way: that one moved on,
 * and the text after it goes along. The place of a
 * character taken along says nothing of where the paragraph starts, so a character that one of
 * the holders only took along gives none of them its key (`takenBy`).
 *
 * Each holder of a character gets one rank and one key, and all holders are compared by them,
 * so they stand in one order and exactly one of them shows the character.
 *
 * The keys read only shared text, marks, and item order, which every replica holds alike once
 * it holds the same updates. Only a live text gives places: a deleted paragraph's text is
 * collected on a replica with garbage collection and kept on one without, so a character of
 * a deleted text falls back to document order on every replica.
 */
import * as Y from 'yjs';
import { parseClientClock, type LogicalId } from './identity.ts';
import { itemIdentity, type Identity } from './paragraph-text-identity.ts';
import { marksOfText } from './paragraph-text-marks.ts';
import type { FollowAnchor } from './paragraph-text-moves.ts';
import { firstItem, structAt } from './yjs-items.ts';

/** Negative when paragraph `a` comes before paragraph `b` in the document. */
type Order = (a: LogicalId, b: LogicalId) => number;

/** How many paragraphs keep their keys between reads. */
const MAX_CACHED = 4096;

/** The item that holds a character, and its live text, or null when it has none. */
function placeOf(doc: Y.Doc, identity: Identity): { item: Y.Item; text: Y.Text } | null {
  const parsed = parseClientClock(identity);
  const item = parsed ? structAt(doc, parsed) : null;
  const text = item?.parent;
  if (!item || !(text instanceof Y.Text)) return null;
  for (
    let holder = text._item;
    holder;
    holder = holder.parent instanceof Y.AbstractType ? holder.parent._item : null
  ) {
    if (holder.deleted) return null;
  }
  return { item, text };
}

/**
 * Where each character a text holds stands in it, deleted or not: its own characters and the
 * copies it holds, by identity, at the first place each one stands.
 */
function placesIn(text: Y.Text): Map<Identity, number> {
  const places = new Map<Identity, number>();
  let at = 0;
  for (let item = firstItem(text); item; item = item.right) {
    for (let offset = 0; offset < item.length; offset += 1, at += 1) {
      const identity = itemIdentity(text, item, offset);
      if (!places.has(identity)) places.set(identity, at);
    }
  }
  return places;
}

/** The moved copies a paragraph holds of one source's characters, deleted or not. */
interface Held {
  readonly places: ReadonlyMap<Identity, number>;
  /** Their places in the source, in the paragraph's order. */
  readonly order: readonly number[];
  /** Those the paragraph only took along (`adoptFollowingText`), by place, or null. */
  readonly brought: ReadonlyMap<number, Identity> | null;
  /** The places of `brought` whose character stood after one the paragraph still holds. */
  readonly beside: ReadonlySet<number>;
  /** The last key `keyOf` read, for what the holders took along then. */
  key: { readonly taken: Taken; readonly at: number | null } | null;
}

/** The places in a source of the moved copies a paragraph holds, in the paragraph's order. */
function* heldPlaces(
  text: Y.Text,
  places: ReadonlyMap<Identity, number>
): Generator<{ at: number; identity: Identity; follow: FollowAnchor | null }> {
  const marks = marksOfText(text);
  for (let item = firstItem(text); item; item = item.right) {
    for (let offset = 0; offset < item.length; offset += 1) {
      const clock = item.id.clock + offset;
      if (!marks.origin('move', item.id.client, clock)) continue;
      const identity = itemIdentity(text, item, offset);
      const at = places.get(identity);
      if (at === undefined) continue;
      yield { at, identity, follow: marks.follow(item.id.client, clock) };
    }
  }
}

function heldIn(text: Y.Text | null, places: ReadonlyMap<Identity, number>): Held {
  const order: number[] = [];
  const brought = new Map<number, Identity>();
  const anchors = new Map<number, Set<Identity>>();
  const moved: number[] = [];
  for (const { at, identity, follow } of text ? heldPlaces(text, places) : []) {
    order.push(at);
    if (!follow) {
      moved.push(at);
      continue;
    }
    brought.set(at, identity);
    anchors.set(at, (anchors.get(at) ?? new Set()).add(follow.identity));
  }
  // A paragraph can take a character along and hold a moved copy of it too.
  if (brought.size > 0) for (const at of moved) brought.delete(at);
  const live = text && brought.size > 0 ? liveIn(text) : null;
  const beside = new Set<number>();
  for (const at of brought.keys())
    for (const anchor of anchors.get(at)!) if (live!.has(anchor)) beside.add(at);
  return { places, order, brought: brought.size > 0 ? brought : null, beside, key: null };
}

/** The characters a text holds that are not deleted. */
function liveIn(text: Y.Text): Set<Identity> {
  const live = new Set<Identity>();
  for (let item = firstItem(text); item; item = item.right) {
    if (item.deleted) continue;
    for (let offset = 0; offset < item.length; offset += 1)
      live.add(itemIdentity(text, item, offset));
  }
  return live;
}

/** A run of one author's characters that a paragraph holds a copy of. */
interface Holding {
  readonly run: { readonly start: number; readonly end: number };
  readonly paragraph: LogicalId;
}

/** What holders of one character took along, for `compare`. */
interface Taken {
  /** The place of the character in the source. */
  readonly at: number | undefined;
  /** What each holder that took characters along took, by place. */
  readonly by: readonly ReadonlyMap<number, Identity>[];
}

const tookAlong = (taken: Taken, at: number): boolean => taken.by.some((places) => places.has(at));

/** Consecutive characters of one source that the same holders hold in the same way. */
interface Segment {
  readonly start: number;
  readonly end: number;
  readonly source: Y.Text | null;
  readonly taken: Taken | null;
}

export class CopyHolderOrder {
  /** Each source text's places, read again when the paragraph that holds it changes. */
  private readonly places = new Map<Y.Text, Map<Identity, number>>();
  /** Each paragraph's key in each source, for the places it was read against. */
  private readonly keys = new Map<LogicalId, Map<Y.Text, Held>>();

  constructor(
    private readonly textOf: (paragraphId: LogicalId) => Y.Text | null,
    private readonly order: Order
  ) {}

  /**
   * The live texts that hold `length` characters of `client` from `from`, as consecutive
   * pieces: one author's consecutive characters can stand in several texts. A piece whose
   * characters stand in no live text, or have not arrived, has a null source.
   */
  sourceSegments(
    paragraphId: LogicalId,
    client: number,
    from: number,
    length: number
  ): { readonly start: number; readonly end: number; readonly source: Y.Text | null }[] {
    const doc = this.textOf(paragraphId)?.doc;
    const pieces: { start: number; end: number; source: Y.Text | null }[] = [];
    const end = from + length;
    for (let clock = from; clock < end;) {
      let struct: Y.AbstractStruct | null = null;
      try {
        struct =
          doc && clock < Y.getState(doc.store, client)
            ? Y.getItem(doc.store, Y.createID(client, clock))
            : null;
      } catch {
        struct = null;
      }
      const next = struct ? Math.min(end, struct.id.clock + struct.length) : end;
      const source = struct && doc ? (placeOf(doc, `${client}:${clock}`)?.text ?? null) : null;
      const last = pieces.at(-1);
      if (last && last.source === source) last.end = next - from;
      else pieces.push({ start: clock - from, end: next - from, source });
      clock = Math.max(next, clock + 1);
    }
    return pieces;
  }

  /**
   * `sourceSegments`, each with what its holders took along (`takenBy`). When one of them took
   * text along, a segment ends where the holders change, or what one of them took along starts
   * or ends. `entries` are the runs of other holders.
   */
  segments(
    paragraphId: LogicalId,
    entries: readonly Holding[],
    client: number,
    from: number,
    length: number
  ): Segment[] {
    return this.sourceSegments(paragraphId, client, from, length).flatMap((piece): Segment[] => {
      const inside = entries.filter(
        ({ run }) => run.start < from + piece.end && run.end > from + piece.start
      );
      // A paragraph that alone holds its copies needs no order.
      if (inside.every((entry) => entry.paragraph === paragraphId))
        return [{ ...piece, taken: null }];
      const { source } = piece;
      const everyone = new Set([paragraphId, ...inside.map((entry) => entry.paragraph)]);
      if (!source || !this.takenBy(everyone, source, undefined)) return [{ ...piece, taken: null }];
      const cuts = new Set([piece.start, piece.end]);
      const cut = (at: number): void => {
        if (at > piece.start && at < piece.end) cuts.add(at);
      };
      for (const { run } of inside) {
        cut(run.start - from);
        cut(run.end - from);
      }
      for (const id of everyone) {
        const { brought, beside } = this.heldBy(id, source);
        const clocks = new Map<number, boolean>();
        for (const [at, identity] of brought ?? []) {
          const parsed = parseClientClock(identity);
          if (parsed?.client === client) clocks.set(parsed.clock, beside.has(at));
        }
        for (const [clock, stands] of clocks) {
          if (clocks.get(clock - 1) !== stands) cut(clock - from);
          if (clocks.get(clock + 1) !== stands) cut(clock + 1 - from);
        }
      }
      const sorted = [...cuts].sort((a, b) => a - b);
      return sorted.slice(1).map((end, index) => {
        const start = sorted[index]!;
        const here = inside.filter(({ run }) => run.start <= from + start && run.end >= from + end);
        const holders = [paragraphId, ...here.map((entry) => entry.paragraph)];
        const taken = this.takenBy(holders, source, `${client}:${from + start}`);
        return { start, end, source, taken };
      });
    });
  }

  /** The live text that holds a character, which `compare` reads keys in, or null. */
  sourceOf(paragraphId: LogicalId, identity: Identity): Y.Text | null {
    const doc = this.textOf(paragraphId)?.doc;
    return (doc && placeOf(doc, identity)?.text) ?? null;
  }

  /**
   * What `holders`, all the holders of `identity`, only took along from `source`, or null when
   * they took nothing along. Every comparison between them reads the same places, so the
   * holders keep one order.
   */
  private takenBy(
    holders: Iterable<LogicalId>,
    source: Y.Text | null,
    identity: Identity | undefined
  ): Taken | null {
    if (!source) return null;
    const by: ReadonlyMap<number, Identity>[] = [];
    for (const id of holders) {
      const { brought } = this.heldBy(id, source);
      if (brought) by.push(brought);
    }
    if (by.length === 0) return null;
    const at = identity === undefined ? undefined : this.placesOf(source).get(identity);
    return { at, by };
  }

  /**
   * Negative when the copy in `a` of a character of `source` (`sourceOf`) gives way to the
   * copy in `b`, which then shows; positive the other way. Never zero for two paragraphs.
   * `taken` is `takenBy` of every holder of that character.
   */
  compare(a: LogicalId, b: LogicalId, source: Y.Text | null, taken: Taken | null): number {
    if (a === b) return 0;
    if (source && taken?.at !== undefined && tookAlong(taken, taken.at)) {
      const rank = (id: LogicalId): number => {
        const { brought, beside } = this.heldBy(id, source);
        return !brought?.has(taken.at!) ? 2 : beside.has(taken.at!) ? 1 : 0;
      };
      const difference = rank(a) - rank(b);
      if (difference !== 0) return difference;
    }
    if (source) {
      const first = this.keyOf(a, source, taken);
      const second = this.keyOf(b, source, taken);
      if (first !== second) {
        if (first === null) return -1;
        if (second === null) return 1;
        return first - second;
      }
    }
    return this.order(a, b);
  }

  /**
   * The paragraph of `paragraphs` whose copy of `identity` shows: for a moved copy by
   * `compare`, and for a copy an undo put back by document order alone.
   */
  lastOf(paragraphs: readonly LogicalId[], identity: Identity, moved: boolean): LogicalId | null {
    const source = moved && paragraphs.length > 1 ? this.sourceOf(paragraphs[0]!, identity) : null;
    const taken = this.takenBy(paragraphs, source, identity);
    let last: LogicalId | null = null;
    for (const id of paragraphs) {
      if (last === null || this.compare(id, last, source, taken) > 0) last = id;
    }
    return last;
  }

  /** A paragraph's text or marks changed: read its keys, and its text as a source, again. */
  forget(paragraphId: LogicalId): void {
    this.keys.delete(paragraphId);
    const text = this.textOf(paragraphId);
    if (text) this.places.delete(text);
  }

  clear(): void {
    this.keys.clear();
    this.places.clear();
  }

  /**
   * The key of a holder: the place of the first copy it holds that no holder only took along.
   * A paragraph that holds nothing else has the place of its first copy.
   */
  private keyOf(paragraphId: LogicalId, source: Y.Text, taken: Taken | null): number | null {
    const held = this.heldBy(paragraphId, source);
    const first = held.order[0] ?? null;
    if (first === null || !taken || !tookAlong(taken, first)) return first;
    const known = held.key;
    if (
      known?.taken.by.length === taken.by.length &&
      known.taken.by.every((places, index) => places === taken.by[index])
    )
      return known.at;
    const at = held.order.find((place) => !tookAlong(taken, place)) ?? first;
    held.key = { taken, at };
    return at;
  }

  private placesOf(source: Y.Text): ReadonlyMap<Identity, number> {
    let places = this.places.get(source);
    if (!places) {
      if (this.places.size >= MAX_CACHED) this.places.clear();
      places = placesIn(source);
      this.places.set(source, places);
    }
    return places;
  }

  private heldBy(paragraphId: LogicalId, source: Y.Text): Held {
    const places = this.placesOf(source);
    let keys = this.keys.get(paragraphId);
    const known = keys?.get(source);
    if (known && known.places === places) return known;
    const held = heldIn(this.textOf(paragraphId), places);
    if (!keys) {
      if (this.keys.size >= MAX_CACHED) this.keys.clear();
      keys = new Map();
      this.keys.set(paragraphId, keys);
    }
    keys.set(source, held);
    return held;
  }
}
