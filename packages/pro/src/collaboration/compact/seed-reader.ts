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
 * nothing. When it wrote an item, the item's neighbours were next to each other. The place of
 * an item then needs no search, no item is split, and no two merge. The time to read a baseline
 * grows with the number of its items alone.
 *
 * Every session reads all records of its room before it shows the document. So this puts the
 * items where Yjs would, without what Yjs does for an update that can conflict with others.
 */
import * as Y from 'yjs';
import { asciiText, BaselineError } from './bytes.ts';
import type { SeedLayout } from './layout.ts';

// A reader needs about 300 bytes of memory for each unit of cost, whatever a seed holds. The most
// costly seed takes 2.4 GB and four seconds in Node.js. A document with 200,000 nodes, the most one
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
const TYPE_KINDS = [Y.Array, Y.Map, Y.Text];

/** The parts of an item that an update can leave out, by their bit in its info. */
const HAS_ORIGIN = 128;
const HAS_RIGHT_ORIGIN = 64;
const HAS_KEY = 32;

/** How an update marks an object, and a string. */
const OBJECT_VALUE = 118;
const STRING_VALUE = 119;
/** How an update marks a string, a Boolean, a number, and null. */
const PLAIN_VALUES = new Set([119, 120, 121, 123, 124, 125, 126]);

/** What the content of an item costs on top of the item, as {@link SeedDecoder} counts it. */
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
  const groups = layout.checkGroups();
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
    const { id, origin, rightOrigin, parent } = struct;
    const holder = parent instanceof Y.AbstractType ? parent._item : null;
    groups.next(id.clock, origin, rightOrigin, holder?.id ?? null);
    before = struct;
  }
  if (cost > MAX_COST) throw new BaselineError('too-large');
  groups.end();
}

/**
 * Decodes the items of a seed. It takes their strings from `nextString`, and stops when an
 * update claims more than a seed holds, or something else. The version 2 encoding repeats a
 * value with a count.
 */
class SeedDecoder extends Y.UpdateDecoderV2 {
  private cost = 0;
  /** Reads the numbers and strings within a value. */
  private readonly plain = new Y.UpdateDecoderV1(this.restDecoder);
  /** Where the values start, and their bytes as ASCII, to cut the strings among them from. */
  private readonly restStart = this.restDecoder.pos;
  private readonly restText = asciiText(this.restDecoder.arr.subarray(this.restStart));

  constructor(
    update: Uint8Array,
    private readonly seed: number,
    nextString: () => string
  ) {
    // What Yjs reads an update from is these two fields.
    super({ arr: update, pos: 0 } as never);
    // Yjs reads both keys and text here.
    this.stringDecoder = { read: nextString } as never;
  }

  /** The number of items. The clocks of a seed start at 0. */
  readStart(): number {
    if (this.plain.readLen() !== 1) throw new BaselineError('records');
    const count = this.plain.readLen();
    if (this.readClient() !== this.seed) throw new BaselineError('client');
    if (this.plain.readLen() !== 0) throw new BaselineError('records');
    this.spend(count);
    return count;
  }
  /** A seed deletes nothing. */
  readEnd(): void {
    if (this.plain.readLen() !== 0) throw new BaselineError('content');
  }

  readContent(kind: number): Y.Item['content'] {
    switch (CONTENT_KINDS.get(kind)) {
      case Y.ContentString:
        return new Y.ContentString(this.readString());
      case Y.ContentAny:
        return new Y.ContentAny(this.readValues());
      case Y.ContentFormat:
        return new Y.ContentFormat(this.readKey(), this.readJSON() as never);
      case Y.ContentEmbed:
        return new Y.ContentEmbed(this.readJSON() as never);
      case Y.ContentType:
        return new Y.ContentType(this.readType());
      default:
        throw new BaselineError('content');
    }
  }
  private readType(): Y.AbstractType<unknown> {
    this.spend(TYPE_COST);
    const Type = TYPE_KINDS[this.readTypeRef()];
    if (!Type) throw new BaselineError('content');
    return new Type() as Y.AbstractType<unknown>;
  }
  private readValues(): unknown[] {
    const values: unknown[] = [];
    for (let left = this.readLen(); left > 0; left -= 1) values.push(this.readAny());
    return values;
  }
  override readAny(): unknown {
    this.spend(1);
    const kind = this.valueKind();
    if (!PLAIN_VALUES.has(kind)) throw new BaselineError('content');
    return (kind === STRING_VALUE ? this.readAscii() : null) ?? super.readAny();
  }
  /** A short string of ASCII, or null for another one. Most values are such strings. */
  private readAscii(): string | null {
    const { arr, pos } = this.restDecoder;
    const start = pos + 2;
    const length = arr[pos + 1] ?? 0;
    const end = start + length;
    // A longer one has a length of two bytes or more.
    if (length > 127 || end > arr.length) return null;
    for (let at = start; at < end; at += 1) if (arr[at]! > 127) return null;
    this.restDecoder.pos = end;
    return this.restText.slice(start - this.restStart, end - this.restStart);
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
    item.origin !== null &&
    Y.compareIDs(item.origin, before.lastId) &&
    Y.compareIDs(item.rightOrigin, before.rightOrigin)
  );
}

/** Puts the items of a seed into an empty document, in the order of their clocks. */
class SeedPlaces {
  private readonly items: Y.Item[] = [];
  private readonly roots = new Map<string, Y.AbstractType<unknown>>();
  /** The clock after the last item. */
  private clock = 0;

  constructor(
    private readonly transaction: Y.Transaction,
    private readonly layout: SeedLayout
  ) {
    if (transaction.doc.store.clients.has(layout.seed)) throw new BaselineError('records');
  }

  /** Read the next item, and put it where it belongs. */
  add(decoder: SeedDecoder, groups: ReturnType<SeedLayout['checkGroups']>): void {
    const info = decoder.readInfo();
    const origin = (info & HAS_ORIGIN) > 0 ? decoder.readLeftID() : null;
    const rightOrigin = (info & HAS_RIGHT_ORIGIN) > 0 ? decoder.readRightID() : null;
    // An item without a neighbour names its parent: a root, or the item that holds the type.
    let holder: string | Y.ID | null = null;
    let key: string | null = null;
    if (!origin && !rightOrigin) {
      holder = decoder.readParentInfo() ? decoder.readString() : decoder.readLeftID();
      if ((info & HAS_KEY) > 0) key = decoder.readString();
    }
    const content = decoder.readContent(info & 31);
    const { clock, items, transaction } = this;
    groups.next(clock, origin, rightOrigin, holder instanceof Y.ID ? holder : null);

    const left = origin && this.itemAt(origin.clock);
    if (left && left.id.clock + left.length - 1 !== origin.clock) throw new BaselineError('order');
    const right = rightOrigin && this.itemAt(rightOrigin.clock);
    if (right && right.id.clock !== rightOrigin.clock) throw new BaselineError('order');
    const beside = left ?? right;
    const parent = beside ? (beside.parent as Y.AbstractType<unknown>) : this.typeOf(holder!);
    const item = new Y.Item(
      Y.createID(this.layout.seed, clock),
      left,
      // An item of one clock shares its ID with the ones that name it, as in Yjs.
      left?.length === 1 ? left.id : origin,
      right,
      right ? right.id : null,
      parent,
      beside ? beside.parentSub : key,
      content
    );
    const before = items[items.length - 1];
    if (item.length < 1) throw new BaselineError('records');
    if (before && mergesWith(before, item)) throw new BaselineError('order');
    if (item.parentSub !== null) setKey(item, parent._map);
    else addBeside(item, parent);
    if (items.push(item) === 1) transaction.doc.store.clients.set(item.id.client, items);
    this.clock += item.length;
    content.integrate(transaction, item);
  }

  /** Throws unless the items have all clocks of the seed. */
  end(): void {
    if (this.clock !== this.layout.end) throw new BaselineError('records');
  }

  private itemAt(clock: number): Y.Item {
    const { items } = this;
    if (!(clock >= 0 && clock < this.clock)) throw new BaselineError('order');
    // Most items name the one before them.
    const last = items[items.length - 1]!;
    return clock >= last.id.clock ? last : items[Y.findIndexSS(items, clock)]!;
  }

  private typeOf(holder: string | Y.ID): Y.AbstractType<unknown> {
    if (typeof holder === 'string') {
      const known = this.roots.get(holder);
      if (known) return known;
      if (this.roots.size === MAX_ROOTS) throw new BaselineError('too-large');
      const root = this.transaction.doc.get(holder) as Y.AbstractType<unknown>;
      this.roots.set(holder, root);
      return root;
    }
    const { content } = this.itemAt(holder.clock);
    if (!(content instanceof Y.ContentType)) throw new BaselineError('order');
    return content.type;
  }
}

/** Set the entry of a map that `item` is. A seed sets each key once. */
function setKey(item: Y.Item, map: Map<string, Y.Item>): void {
  const { size } = map;
  map.set(item.parentSub!, item);
  if (item.left || item.right || map.size === size) throw new BaselineError('order');
}

/** Put an item between its neighbours, which are next to each other. */
function addBeside(item: Y.Item, parent: Y.AbstractType<unknown>): void {
  const { left, right } = item;
  const following = left ? left.right : right ? right.left : parent._start;
  if (following !== (left ? right : null)) throw new BaselineError('order');
  if (left) left.right = item;
  else parent._start = item;
  if (right) right.left = item;
  if (item.countable) parent._length += item.length;
}

/**
 * Read a seed into `document`, which is empty. Throws when `update` is not one: the document then
 * holds a part of it, and nobody may use it.
 *
 * Nobody observes the records yet, so the transaction names no type as changed.
 */
export function readSeed(
  update: Uint8Array,
  document: Y.Doc,
  layout: SeedLayout,
  nextString: () => string
): void {
  const decoder = new SeedDecoder(update, layout.seed, nextString);
  Y.transact(
    document,
    (transaction) => {
      const places = new SeedPlaces(transaction, layout);
      const groups = layout.checkGroups();
      for (let left = decoder.readStart(); left > 0; left -= 1) places.add(decoder, groups);
      decoder.readEnd();
      places.end();
      groups.end();
    },
    null,
    false
  );
}
