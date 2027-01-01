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
 * the source, a holder's key is the place in the source of the first character it holds a
 * moved copy of, deleted or not, that the source holds too: as its own character, or as a copy
 * it holds itself, as a paragraph split off a split paragraph does. The copy whose key stands
 * later in the source shows, as a later split point does. A deleted copy keeps its identity
 * and its mark, and a block move changes no text, so the keys stay while peers edit and move
 * the paragraphs. Document order decides between holders with the same key. A holder with no
 * key gives way to one with a key.
 *
 * Joins and undo can give a holder an order that is not the one of the source:
 *
 * - A join can bring the start of a text behind its end. The holders of the splits that follow
 *   keep that order, and a key is the place in it instead of in the source (`lineOf`). After
 *   an undo of that join the source's order counts again (`joinUndone`).
 * - A join and an undo can write copies in front of ones the paragraph held before. Those give
 *   their own characters a key, and give none to the characters behind them (`inFrontReader`).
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
import type { IdentityRun } from './paragraph-identity-index.ts';
import { itemIdentity, type Identity } from './paragraph-text-identity.ts';
import { MAX_MARK_CHAIN, marksOfText, type MarkLookup } from './paragraph-text-marks.ts';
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

/** The moved copies a paragraph holds in front of ones it held before (`inFrontReader`). */
interface InFront {
  /** Their places in the source, in the paragraph's order. */
  readonly order: readonly number[];
  /** Those with a copy that is not deleted, by place. */
  readonly live: ReadonlyMap<number, Identity>;
}

/** The moved copies a paragraph holds of one source's characters, deleted or not. */
interface Held {
  readonly places: ReadonlyMap<Identity, number>;
  /** Their places in the source, in the paragraph's order, each at its first copy. */
  readonly order: readonly number[];
  /**
   * The same without the copies written in front of ones the paragraph held (`inFrontReader`). An
   * undo puts copies back in front of the deleted ones, which stand where the move put them.
   */
  readonly firstOrder: readonly number[];
  /** What later moves wrote in front in a reordered paragraph, or null. */
  readonly front: InFront | null;
  /** Whether that order is not the one of the source. */
  readonly reordered: boolean;
  /** The places of which a reordered paragraph holds only deleted copies. */
  readonly gone: ReadonlySet<number>;
  /** The places of which an undo or a redo put a copy back in it, deleted or not. */
  readonly putBack: ReadonlySet<number>;
  /** Those the paragraph only took along (`adoptFollowingText`), by place, or null. */
  readonly brought: ReadonlyMap<number, Identity> | null;
  /** The places of `brought` whose character stood after one the paragraph still holds. */
  readonly beside: ReadonlySet<number>;
  /** The last key `keyOf` read, for what the holders took along then. */
  key:
    (Pick<Taken, 'line' | 'by'> & { readonly inFront: boolean; readonly at: number | null }) | null;
}

/**
 * Tells whether an item was written in front of a moved copy of the source that the text held
 * then. A join does that when the paragraph still holds copies that show elsewhere. What Yjs
 * keeps as the right origin can be a formatting marker or deleted text in front of that copy.
 *
 * Garbage collection removes what a deleted item held and merges it with its neighbors, at
 * another time on each replica. So each character is read alone, and a deleted one only by
 * its mark.
 */
function inFrontReader(
  text: Y.Text,
  places: ReadonlyMap<Identity, number>
): (item: Y.Item) => boolean {
  const { doc } = text;
  const marks = marksOfText(text);
  const starts = new Map<Y.Item, number>();
  const items: Y.Item[] = [];
  let length = 0;
  for (let item = firstItem(text); item; item = item.right) {
    items.push(item);
    starts.set(item, length);
    length += item.length;
  }
  // For each character, whether the first one from it on that counts is such a copy.
  const answers: boolean[] = new Array<boolean>(length);
  let answer = false;
  for (const item of items.reverse()) {
    for (let offset = item.length - 1; offset >= 0; offset -= 1) {
      if (marks.origin('move', item.id.client, item.id.clock + offset))
        answer = places.has(itemIdentity(text, item, offset));
      else if (!item.deleted && item.countable) answer = false;
      answers[starts.get(item)! + offset] = answer;
    }
  }
  return ({ rightOrigin }) => {
    const right = rightOrigin && doc ? structAt(doc, rightOrigin) : null;
    const start = right ? starts.get(right) : undefined;
    return start !== undefined && answers[start + rightOrigin!.clock - right!.id.clock]!;
  };
}

/**
 * The character a copy followed when its paragraph took it along, or null for one a move
 * brought. A copy an undo or redo put back has no mark of its own and names the one it replaces.
 */
function followOf(marks: MarkLookup, client: number, clock: number): FollowAnchor | null {
  for (let step = 0; step < MAX_MARK_CHAIN; step += 1) {
    const follow = marks.follow(client, clock);
    if (follow) return follow;
    const replaced = marks.origin('replace', client, clock);
    if (!replaced) return null;
    clock = replaced.clock + (clock - replaced.firstClock);
    client = replaced.client;
  }
  return null;
}

/** The places in a source of the moved copies a paragraph holds, in the paragraph's order. */
function* heldPlaces(
  text: Y.Text,
  places: ReadonlyMap<Identity, number>
): Generator<{
  at: number;
  identity: Identity;
  follow: FollowAnchor | null;
  deleted: boolean;
  putBack: boolean;
  item: Y.Item;
}> {
  const marks = marksOfText(text);
  for (let item = firstItem(text); item; item = item.right) {
    for (let offset = 0; offset < item.length; offset += 1) {
      const clock = item.id.clock + offset;
      if (!marks.origin('move', item.id.client, clock)) continue;
      const identity = itemIdentity(text, item, offset);
      const at = places.get(identity);
      if (at === undefined) continue;
      const follow = followOf(marks, item.id.client, clock);
      const putBack = marks.origin('restore', item.id.client, clock) !== null;
      yield { at, identity, follow, deleted: item.deleted, putBack, item };
    }
  }
}

function heldIn(text: Y.Text | null, places: ReadonlyMap<Identity, number>): Held {
  const copies = text ? [...heldPlaces(text, places)] : [];
  // A paragraph can take a character along and hold a moved copy of it too: that one counts.
  const moved = new Set(copies.filter(({ follow }) => !follow).map(({ at }) => at));
  const order: number[] = [];
  const firstOrder: number[] = [];
  const frontOrder: number[] = [];
  const front = new Map<number, Identity>();
  const brought = new Map<number, Identity>();
  const anchors = new Map<number, Set<Identity>>();
  const counted = copies.filter(({ at, follow }) => !follow || !moved.has(at));
  const reordered = counted.some(({ at }, index) => index > 0 && at < counted[index - 1]!.at);
  const isInFront = text && reordered ? inFrontReader(text, places) : () => false;
  for (const { at, identity, follow, item, putBack, deleted } of counted) {
    order.push(at);
    if (!isInFront(item)) firstOrder.push(at);
    else if (!putBack) {
      frontOrder.push(at);
      if (!deleted) front.set(at, identity);
    }
    if (!follow) continue;
    brought.set(at, identity);
    anchors.set(at, (anchors.get(at) ?? new Set()).add(follow.identity));
  }
  const kept = new Set(copies.filter(({ deleted }) => !deleted).map(({ at }) => at));
  const live = text && brought.size > 0 ? liveIn(text) : null;
  const beside = new Set<number>();
  for (const at of brought.keys())
    for (const anchor of anchors.get(at)!) if (live!.has(anchor)) beside.add(at);
  return {
    places,
    order: [...new Set(order)],
    reordered,
    firstOrder: [...new Set(firstOrder)],
    front: front.size > 0 ? { order: frontOrder, live: front } : null,
    gone: new Set(reordered ? order.filter((at) => !kept.has(at)) : []),
    putBack: new Set(copies.filter((copy) => copy.putBack).map(({ at }) => at)),
    brought: brought.size > 0 ? brought : null,
    beside,
    key: null,
  };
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
  /** Where each place of the source stands in the text the holders split off from, or null. */
  readonly line: ReadonlyMap<number, number> | null;
}

/** Whether `part` holds its places in the order in which `whole` holds them. */
function standsIn(part: readonly number[], whole: ReadonlyMap<number, number>): boolean {
  let last = -1;
  for (const place of part) {
    const at = whole.get(place);
    if (at === undefined || at < last) return false;
    last = at;
  }
  return true;
}

const tookAlong = (taken: Taken, at: number): boolean => taken.by.some((places) => places.has(at));

/**
 * Whether an undo took back the join that gave a holder its order. The undo deletes the copies
 * the join wrote there and puts the characters back in the paragraph they came from.
 */
const joinUndone = (held: Held, all: readonly Held[]): boolean =>
  [...held.gone].some((at) => all.some((other) => other !== held && other.putBack.has(at)));

/**
 * The order of the text that every holder split off from, when a join and a split gave it
 * another one than the source: the order of a holder that holds all that the others hold.
 */
function lineOf(all: readonly Held[]): Taken['line'] {
  for (const held of all) {
    const { order, reordered } = held;
    if (!reordered || all.some((other) => other.order.length > order.length)) continue;
    const line = new Map(order.map((place, at) => [place, at]));
    if (all.every((other) => standsIn(other.order, line)) && !joinUndone(held, all)) return line;
  }
  return null;
}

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

  /** The last `lineOf`: consecutive characters mostly have the same holders. */
  private line: { readonly all: readonly Held[]; readonly line: Taken['line'] } | null = null;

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
        const { brought, beside, front } = this.heldBy(id, source);
        // Cut where the characters of `client` start or stop to be alike for `compare`.
        const cutAt = (places: Iterable<[number, Identity]>, kind: (at: number) => boolean) => {
          const clocks = new Map<number, boolean>();
          for (const [at, identity] of places) {
            const parsed = parseClientClock(identity);
            if (parsed?.client === client) clocks.set(parsed.clock, kind(at));
          }
          for (const [clock, stands] of clocks) {
            if (clocks.get(clock - 1) !== stands) cut(clock - from);
            if (clocks.get(clock + 1) !== stands) cut(clock + 1 - from);
          }
        };
        cutAt(brought ?? [], (at) => beside.has(at));
        cutAt(front?.live ?? [], () => true);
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
   * What `holders`, all the holders of `identity`, only took along from `source`, and the order
   * of their text, or null when they took nothing along and keep the source's order. Every
   * comparison between them reads the same places, so the holders keep one order.
   */
  private takenBy(
    holders: Iterable<LogicalId>,
    source: Y.Text | null,
    identity: Identity | undefined
  ): Taken | null {
    if (!source) return null;
    const by: ReadonlyMap<number, Identity>[] = [];
    const all = [...holders].map((id) => this.heldBy(id, source));
    for (const { brought } of all) if (brought) by.push(brought);
    const reordered = all.some((held) => held.reordered);
    if (by.length === 0 && !reordered) return null;
    const at = identity === undefined ? undefined : this.placesOf(source).get(identity);
    return { at, by, line: at === undefined || !reordered ? null : this.lineFor(all) };
  }

  private lineFor(all: readonly Held[]): Taken['line'] {
    const known = this.line;
    if (known?.all.length === all.length && known.all.every((held, index) => held === all[index]))
      return known.line;
    const line = lineOf(all);
    this.line = { all, line };
    return line;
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
    this.line = null;
  }

  /**
   * The key of a holder: the place of the first copy it holds that no holder only took along,
   * in `line`, or without a line in the source. Copies written in front of ones it held count
   * only for a character they hold. A paragraph that holds nothing else counts them all.
   */
  private keyOf(paragraphId: LogicalId, source: Y.Text, taken: Taken | null): number | null {
    const held = this.heldBy(paragraphId, source);
    const line = taken?.line ?? null;
    const inFront = !line && taken?.at !== undefined && held.front?.live.has(taken.at) === true;
    const known = held.key;
    if (
      known &&
      known.line === line &&
      known.inFront === inFront &&
      known.by.length === (taken?.by.length ?? 0) &&
      known.by.every((places, index) => places === taken!.by[index])
    )
      return known.at;
    const counts = (place: number): boolean => !taken || !tookAlong(taken, place);
    // A holder holds its places in the order of the line, so its first one comes first there.
    const first =
      (line ? undefined : (inFront ? held.front!.order : held.firstOrder).find(counts)) ??
      held.order.find(counts) ??
      held.order[0] ??
      null;
    const at = first === null ? null : (line?.get(first) ?? first);
    held.key = { line, inFront, by: taken?.by ?? [], at };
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

  /**
   * For each of `length` consecutive clocks from `from`, how many of `entries` hold it, and
   * how many of those show it instead of `paragraphId` (none for null). Each holder's order is
   * read once, and a sweep counts the rest: a peer that copies one run into many paragraphs
   * made a scan of every holder for every character cost the copies squared times the run.
   */
  coverage(
    kind: 'move' | 'restore',
    entries: readonly { readonly run: IdentityRun; readonly paragraph: LogicalId }[],
    client: number,
    from: number,
    length: number,
    paragraphId: LogicalId | null
  ): { readonly any: Int32Array; readonly later: Int32Array } {
    const any = new Int32Array(length + 1);
    const later = new Int32Array(length + 1);
    // The texts the run's characters come from, read once per piece.
    const pieces =
      paragraphId !== null && kind === 'move' && entries.length > 0
        ? this.segments(paragraphId, entries, client, from, length)
        : [{ start: 0, end: length, source: null, taken: null }];
    for (const entry of entries) {
      const first = Math.max(entry.run.start, from) - from;
      const last = Math.min(entry.run.end, from + length) - from;
      if (first >= last) continue;
      any[first]! += 1;
      any[last]! -= 1;
      if (paragraphId === null) continue;
      for (const piece of pieces) {
        const start = Math.max(first, piece.start);
        const end = Math.min(last, piece.end);
        if (start >= end) continue;
        const { source, taken } = piece;
        if (this.compare(entry.paragraph, paragraphId, source, taken) > 0) {
          later[start]! += 1;
          later[end]! -= 1;
        }
      }
    }
    for (let at = 1; at <= length; at += 1) {
      any[at]! += any[at - 1]!;
      later[at]! += later[at - 1]!;
    }
    return { any, later };
  }
}
