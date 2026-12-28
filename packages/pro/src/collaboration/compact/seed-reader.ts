/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Reads the records of a baseline into a session's document.
 *
 * Any participant can write a baseline, and compression lets a few bytes name a lot. So this
 * accepts only what a seed writes. One client wrote a seed from start to end and deleted
 * nothing. When it wrote an item, the item's neighbours were next to each other. Yjs then
 * never searches for the place of an item, splits one, or merges two, and the time to read a
 * baseline grows with the number of its items alone.
 */
import * as Y from 'yjs';
import { BaselineError } from './bytes.ts';
import type { SeedLayout } from './layout.ts';

// A reader needs about 300 bytes of memory for each unit of cost, whatever a seed holds. The most
// costly seed takes 3 GB and five seconds in Node.js. A document with 200,000 nodes, the most one
// can have, costs up to 4 million. Runs are no nodes: 400,000 runs, every second one bold and
// italic, cost 8 million, in 15 MiB of XML.
/** The most a seed costs a reader: one for each item, and for each value in it. */
const MAX_COST = 8 * 1024 * 1024;
/** What a shared type costs on top: it takes about three times the memory of another item. */
const TYPE_COST = 2;
/** What the object of an embed costs on top of its fields. */
const OBJECT_COST = 1;
/** An embed names a record and its run. */
const MAX_FIELDS = 8;
/** The room has fewer than twenty roots. */
const MAX_ROOTS = 64;

/** The kinds of content a seed writes, by their number in an update. */
const CONTENT_KINDS = new Map<number, unknown>([
  [4, Y.ContentString],
  [5, Y.ContentEmbed],
  [6, Y.ContentFormat],
  [7, Y.ContentType],
  [8, Y.ContentAny],
]);
const CONTENT_CLASSES = new Set(CONTENT_KINDS.values());
/** Array, map and text, by their number in an update. */
const LAST_TYPE_KIND = 2;

/** How an update marks an object. */
const OBJECT_VALUE = 118;
/** How an update marks a string, a Boolean, a number, and null. */
const PLAIN_VALUES = new Set([119, 120, 121, 123, 124, 125, 126]);

/** What the content of an item costs on top of the item, as {@link seedDecoder} counts it. */
function costOf(content: Y.Item['content']): number {
  if (content instanceof Y.ContentType) return TYPE_COST;
  if (content instanceof Y.ContentAny) return content.arr.length;
  if (content instanceof Y.ContentEmbed) return OBJECT_COST + Object.keys(content.embed).length;
  return content instanceof Y.ContentFormat ? 1 : 0;
}

/**
 * Throws unless a reader accepts `structs`, the seed of `layout`. One client wrote them into
 * a document without other items, and deleted nothing. It wrote each item between two that were
 * next to each other, so their places need no check.
 */
export function refuseUnreadableSeed(
  structs: readonly (Y.Item | Y.GC)[],
  layout: SeedLayout
): void {
  let cost = structs.length;
  let before: Y.Item | null = null;
  for (const struct of structs) {
    const seedItem =
      struct instanceof Y.Item &&
      !struct.deleted &&
      CONTENT_CLASSES.has(struct.content.constructor);
    if (!seedItem) throw new BaselineError('content');
    cost += costOf(struct.content);
    if (before && mergesWith(before, struct)) throw new BaselineError('order');
    before = struct;
  }
  if (cost > MAX_COST) throw new BaselineError('too-large');
  layout.refuseDividedGroups(structs as readonly Y.Item[]);
}

/**
 * A decoder that takes its strings from `nextString`, and stops when an update claims more
 * than a seed holds, or something else. The version 2 encoding repeats a value with a count.
 */
function seedDecoder({ seed, end: clocks }: SeedLayout, nextString: () => string) {
  return class SeedDecoder extends Y.UpdateDecoderV2 {
    /** The lengths of all items cover the clocks once. */
    private left = clocks;
    private cost = 0;
    /** Reads the numbers and strings within a value. */
    private readonly plain = new Y.UpdateDecoderV1(this.restDecoder);
    // Yjs reads both keys and text here.
    override stringDecoder = { read: nextString } as unknown as Y.UpdateDecoderV2['stringDecoder'];

    override readClient(): number {
      const client = super.readClient();
      if (client !== seed) throw new BaselineError('client');
      return client;
    }
    override readInfo(): number {
      this.spend(1);
      const info = super.readInfo();
      if (!CONTENT_KINDS.has(info & 31)) throw new BaselineError('content');
      return info;
    }
    override readLen(): number {
      const length = super.readLen();
      this.left -= length;
      if (!(this.left >= 0)) throw new BaselineError('records');
      return length;
    }
    override readTypeRef(): number {
      this.spend(TYPE_COST);
      const kind = super.readTypeRef();
      if (kind > LAST_TYPE_KIND) throw new BaselineError('content');
      return kind;
    }
    override readAny(): unknown {
      this.spend(1);
      if (!PLAIN_VALUES.has(this.valueKind())) throw new BaselineError('content');
      return super.readAny();
    }
    /** The value of an embed, whose fields hold no other values, or of formatting. */
    override readJSON(): unknown {
      if (this.valueKind() !== OBJECT_VALUE) return this.readAny();
      this.restDecoder.pos += 1;
      this.spend(OBJECT_COST);
      const fields: [name: string, value: unknown][] = [];
      const count = this.plain.readLen();
      if (count > MAX_FIELDS) throw new BaselineError('content');
      for (let left = count; left > 0; left -= 1) {
        fields.push([this.plain.readString(), this.readAny()]);
      }
      return Object.fromEntries(fields);
    }
    /** The name of a format. Yjs gives none for a number it does not know. */
    override readKey(): string {
      const key: unknown = super.readKey();
      if (typeof key !== 'string') throw new BaselineError('content');
      return key;
    }
    private spend(cost: number): void {
      this.cost += cost;
      if (this.cost > MAX_COST) throw new BaselineError('too-large');
    }
    private valueKind(): number {
      return this.restDecoder.arr[this.restDecoder.pos] ?? 0;
    }
    /** A seed deletes nothing. */
    override readDsClock(): number {
      throw new BaselineError('content');
    }
  };
}

/** Whether Yjs places an item where its neighbours are, without a search. */
function hasItsPlace({ left, right, parent, parentSub }: Y.Item): boolean {
  if (!(parent instanceof Y.AbstractType)) return false;
  // A seed sets each key of a map once.
  if (parentSub !== null) return left === null && right === null && !parent._map.has(parentSub);
  if (left !== null) return left.right === right;
  return right === null ? parent._start === null : right.left === null;
}

/**
 * Whether Yjs makes one item of `item` and the one written before it. A seed has two such items
 * only when it wrote into the middle of a text.
 */
function mergesWith(before: Y.Item, item: Y.Item): boolean {
  const { content } = item;
  return (
    content.constructor === before.content.constructor &&
    (content instanceof Y.ContentString || content instanceof Y.ContentAny) &&
    Y.compareIDs(item.origin, before.lastId) &&
    Y.compareIDs(item.rightOrigin, before.rightOrigin)
  );
}

/**
 * Read a seed into `document`. Throws when `update` is not one: the document then holds a part
 * of it, and nobody may use it.
 */
export function readSeed(
  update: Uint8Array,
  document: Y.Doc,
  layout: SeedLayout,
  nextString: () => string
): void {
  const decoder = seedDecoder(layout, nextString) as unknown as typeof Y.UpdateDecoderV2;
  const items = Y.decodeUpdateV2(update, decoder).structs as Y.Item[];
  layout.refuseDividedGroups(items);
  const { store } = document;
  const roots = new Set<string>();
  const place = (transaction: Y.Transaction, item: Y.Item, before: Y.Item | null): void => {
    if (typeof item.parent === 'string') {
      roots.add(item.parent);
      if (roots.size > MAX_ROOTS) throw new BaselineError('too-large');
      item.parent = document.get(item.parent);
    }
    const count = store.clients.get(layout.seed)?.length;
    const missing = item.getMissing(transaction, store) !== null;
    // Yjs splits an item when another one names its middle.
    const split = store.clients.get(layout.seed)?.length !== count;
    if (missing || split || !hasItsPlace(item)) throw new BaselineError('order');
    item.integrate(transaction, 0);
    if (before && mergesWith(before, item)) throw new BaselineError('order');
  };
  Y.transact(
    document,
    (transaction) => {
      let clock = 0;
      let before: Y.Item | null = null;
      for (const item of items) {
        if (item.id.clock !== clock || item.length < 1) throw new BaselineError('records');
        place(transaction, item, before);
        clock += item.length;
        before = item;
      }
      if (clock !== layout.end) throw new BaselineError('records');
    },
    null,
    false
  );
}
