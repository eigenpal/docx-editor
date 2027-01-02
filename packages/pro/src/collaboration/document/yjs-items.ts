/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Every read of Yjs structure that the public Yjs API does not offer, in one place.
 *
 * The collaboration model reads item IDs, origins, neighbors and the store's pending updates.
 * Yjs declares these members in its own types, but outside its documented API, so each read
 * goes through a function here: an upgrade of Yjs is checked in this file, and no other module
 * casts a Yjs value.
 */
import * as Y from 'yjs';

/** The attribute that holds the wrappers of text, such as `w:sdt` (`paragraph-text.ts`). */
const KEY_WRAP = 'w';

/**
 * Keep every formatting marker a peer wrote. After a remote update Yjs deletes, in a local
 * transaction, the markers that look redundant on this replica. A peer's concurrent insert
 * can sit behind such a marker, so the deletion reached it and took away its run and text
 * element. Paragraph text keeps a node's identity in these markers, so none is removed; the
 * text still reads the same attributes, and every replica holds the same markers. Returns
 * the function that stops it.
 */
export function keepFormattingMarkers(doc: Y.Doc): () => void {
  const keep = (transaction: Y.Transaction): void => {
    transaction._needFormattingCleanup = false;
  };
  doc.on('afterTransaction', keep);
  return () => doc.off('afterTransaction', keep);
}

/**
 * Delete `length` characters and embeds of `text` from `index`, and nothing else. Yjs's own
 * delete also removes the formatting markers it finds redundant in the deleted range, as this
 * replica sees it; a peer's concurrent insert there then loses its run and text element.
 */
export function deleteContent(text: Y.Text, index: number, length: number): void {
  const doc = text.doc;
  if (!doc) {
    text.delete(index, length);
    return;
  }
  Y.transact(doc, (transaction) => {
    let skip = index;
    let left = length;
    for (let item = text._start; item && left > 0; item = item.right) {
      if (item.deleted || !item.countable) continue;
      if (skip >= item.length) {
        skip -= item.length;
        continue;
      }
      let target: Y.Item = item;
      if (skip > 0) {
        target = Y.getItemCleanStart(transaction, Y.createID(item.id.client, item.id.clock + skip));
        skip = 0;
      }
      if (left < target.length) {
        Y.getItemCleanStart(transaction, Y.createID(target.id.client, target.id.clock + left));
      }
      left -= target.length;
      target.delete(transaction);
      item = target;
    }
  });
  // Yjs caches index positions while it edits a text; this deletion bypassed that bookkeeping.
  if (text._searchMarker) text._searchMarker.length = 0;
}

/**
 * Format `length` positions of `text` from `index` with `attributes`, and keep the markers
 * right after them that end an attribute of `kept` that the format removes.
 *
 * Yjs deletes such a marker as redundant: once the format removes the attribute, the marker
 * sets what the text already holds there. A peer that kept the attribute on some of those
 * positions at the same time writes its own marker that restores it after them, and that
 * marker then runs on past where the attribute ended, over text that never held it. So each
 * end marker the format deletes is written again in the same place.
 */
export function formatKeepingEnds(
  text: Y.Text,
  index: number,
  length: number,
  attributes: Readonly<Record<string, string | null>>,
  kept: ReadonlySet<string>
): void {
  const doc = text.doc;
  const removed = new Set([...kept].filter((key) => attributes[key] === null));
  if (!doc || length <= 0) return;
  if (removed.size === 0) {
    formatFromText(doc, text, index, length, attributes);
    return;
  }
  Y.transact(doc, (transaction) => {
    // The live markers of a removed attribute between the last position and the next one.
    const ends: Y.Item[] = [];
    let count = 0;
    let reached = false;
    for (let item = text._start; item; item = item.right) {
      if (item.deleted) continue;
      if (item.countable) {
        if (reached) break;
        count += item.length;
        if (count > index + length) break;
        reached = count === index + length;
        continue;
      }
      const content = item.content;
      if (reached && content instanceof Y.ContentFormat && content.value === null) {
        if (removed.has(content.key)) ends.push(item);
      }
    }
    text.format(index, length, { ...attributes });
    for (const end of ends) {
      if (!end.deleted) continue;
      const key = (end.content as Y.ContentFormat).key;
      insertMarker(transaction, text, end, end.right, key, null);
    }
  });
  // Yjs caches index positions while it edits a text; the markers bypassed that bookkeeping.
  if (text._searchMarker) text._searchMarker.length = 0;
}

function insertMarker(
  transaction: Y.Transaction,
  text: Y.Text,
  left: Y.Item | null,
  right: Y.Item | null,
  key: string,
  value: unknown
): Y.Item {
  // Yjs types a format value as an object, but text and null are values too.
  return insertItem(transaction, text, left, right, new Y.ContentFormat(key, value as object));
}

function insertItem(
  transaction: Y.Transaction,
  text: Y.Text,
  left: Y.Item | null,
  right: Y.Item | null,
  content: Y.ContentFormat | Y.ContentString | Y.ContentEmbed
): Y.Item {
  const { clientID, store } = transaction.doc;
  const item = new Y.Item(
    Y.createID(clientID, Y.getState(store, clientID)),
    left,
    left && left.lastId,
    right,
    right && right.id,
    text,
    null,
    content
  );
  item.integrate(transaction, 0);
  return item;
}

/**
 * The item that holds the text at `index`, and the attributes that it reads. Null when that text
 * is in the same wrappers as the text before it, or in none.
 */
function startOfWrapped(
  text: Y.Text,
  index: number
): { item: Y.Item; held: ReadonlyMap<string, unknown> } | null {
  const held = new Map<string, unknown>();
  let offset = index;
  let wrapsBefore: unknown = null;
  for (let item = text._start; item; item = item.right) {
    if (item.deleted) continue;
    if (item.content instanceof Y.ContentFormat) held.set(item.content.key, item.content.value);
    else if (item.countable) {
      const wraps = held.get(KEY_WRAP) ?? null;
      if (offset < item.length)
        return offset === 0 && wraps !== null && wraps !== wrapsBefore ? { item, held } : null;
      wrapsBefore = wraps;
      offset -= item.length;
    }
  }
  return null;
}

/**
 * Format `length` positions of `text` from `index`, and write the markers that start the format
 * directly before the first of them when a wrapper, such as a content control, starts there.
 *
 * Yjs writes them in front of the markers that already stand there. A peer's concurrent insert
 * at the end of the text before then falls between the two. Its closing markers return to what
 * that text holds, and the formatted text reads the attributes of the text before the insert,
 * the content control (`w:sdt`, ECMA-376 Part 1 §17.5.2.31) around that text among them.
 */
function formatFromText(
  doc: Y.Doc,
  text: Y.Text,
  index: number,
  length: number,
  attributes: Readonly<Record<string, string | null>>
): void {
  const first = startOfWrapped(text, index);
  if (!first) {
    text.format(index, length, { ...attributes });
    return;
  }
  Y.transact(doc, (transaction) => {
    const { held } = first;
    let item: Y.Item | null = first.item;
    /** What each changed attribute returns to after the formatted text. */
    const after = new Map<string, unknown>();
    for (const [key, value] of Object.entries(attributes)) {
      const before = held.get(key) ?? null;
      if (before === value) continue;
      after.set(key, before);
      insertMarker(transaction, text, item.left, item, key, value);
    }
    let last: Y.Item = item;
    for (let left = length; item && left > 0; item = item.right) {
      if (item.deleted) continue;
      if (item.countable) {
        if (left < item.length)
          Y.getItemCleanStart(transaction, Y.createID(item.id.client, item.id.clock + left));
        left -= item.length;
        last = item;
      } else if (item.content instanceof Y.ContentFormat) {
        const { key, value } = item.content;
        if (attributes[key] === undefined) continue;
        if (value === attributes[key]) after.delete(key);
        else after.set(key, value);
        item.delete(transaction);
      }
    }
    // Markers that follow and already end the format there, as Yjs treats them.
    for (let next = last.right; after.size > 0 && next; next = next.right) {
      if (!next.deleted) {
        if (!(next.content instanceof Y.ContentFormat)) break;
        const { key, value } = next.content;
        const changed = attributes[key];
        if (changed !== undefined) {
          if (value !== changed) break;
          after.delete(key);
          next.delete(transaction);
        }
      }
      last = next;
    }
    for (let next = last.right; next; next = next.right) {
      if (!next.deleted) {
        if (!(next.content instanceof Y.ContentFormat)) break;
        const { key, value } = next.content;
        if (after.get(key) !== value) break;
        after.delete(key);
      }
      last = next;
    }
    for (const [key, value] of after)
      last = insertMarker(transaction, text, last, last.right, key, value);
  });
  // Yjs caches index positions while it edits a text; the markers bypassed that bookkeeping.
  if (text._searchMarker) text._searchMarker.length = 0;
}

/**
 * Delete the characters and embeds at `positions` of a text in one pass over its items. One
 * `deleteContent` per position walks the text from its start each time, which a peer that
 * plants many copies of one character turned into quadratic work on an honest replica.
 */
export function deletePositions(text: Y.Text, positions: Iterable<number>): void {
  const wanted = [...new Set(positions)].filter((at) => at >= 0).sort((a, b) => a - b);
  if (wanted.length === 0) return;
  const doc = text.doc;
  if (!doc) {
    for (let at = wanted.length - 1; at >= 0; at -= 1) text.delete(wanted[at]!, 1);
    return;
  }
  Y.transact(doc, (transaction) => {
    let next = 0;
    let at = 0;
    for (let item = text._start; item && next < wanted.length; item = item.right) {
      if (item.deleted || !item.countable) continue;
      const end = at + item.length;
      let piece: Y.Item = item;
      let pieceStart = at;
      while (next < wanted.length && wanted[next]! < end) {
        const from = wanted[next]!;
        let to = from + 1;
        next += 1;
        while (next < wanted.length && wanted[next] === to && to < end) {
          to += 1;
          next += 1;
        }
        let target = piece;
        if (from > pieceStart) {
          target = Y.getItemCleanStart(
            transaction,
            Y.createID(piece.id.client, piece.id.clock + (from - pieceStart))
          );
        }
        if (to - from < target.length) {
          Y.getItemCleanStart(
            transaction,
            Y.createID(target.id.client, target.id.clock + (to - from))
          );
        }
        target.delete(transaction);
        piece = to < end ? target.right! : target;
        pieceStart = to;
      }
      // Continue after the last piece of this item, whatever the splits made of it.
      item = piece;
      at = end;
    }
  });
  if (text._searchMarker) text._searchMarker.length = 0;
}

/**
 * The IDs of the characters and embeds at `positions` of a text's visible content. An ID stays
 * the same when later edits shift the positions, so it names the same content afterwards.
 */
export function itemIdsAt(text: Y.Text, positions: Iterable<number>): ItemId[] {
  const wanted = [...new Set(positions)].filter((at) => at >= 0).sort((a, b) => a - b);
  const ids: ItemId[] = [];
  let next = 0;
  let at = 0;
  for (let item = text._start; item && next < wanted.length; item = item.right) {
    if (item.deleted || !item.countable) continue;
    const end = at + item.length;
    for (; next < wanted.length && wanted[next]! < end; next += 1) {
      ids.push({ client: item.id.client, clock: item.id.clock + (wanted[next]! - at) });
    }
    at = end;
  }
  return ids;
}

/** Delete the visible content with the given IDs; content already deleted is left as it is. */
export function deleteItemIds(text: Y.Text, ids: readonly ItemId[]): void {
  if (ids.length === 0) return;
  const byClient = new Map<number, Set<number>>();
  for (const { client, clock } of ids) {
    let clocks = byClient.get(client);
    if (!clocks) byClient.set(client, (clocks = new Set()));
    clocks.add(clock);
  }
  const positions: number[] = [];
  let at = 0;
  for (let item = text._start; item; item = item.right) {
    if (item.deleted || !item.countable) continue;
    const clocks = byClient.get(item.id.client);
    if (clocks) {
      for (let offset = 0; offset < item.length; offset += 1) {
        if (clocks.has(item.id.clock + offset)) positions.push(at + offset);
      }
    }
    at += item.length;
  }
  deletePositions(text, positions);
}

/** The live embed item at `index` of a text's visible content, or null. */
export function embedItemAt(text: Y.Text, index: number): Y.Item | null {
  let at = 0;
  for (let item = text._start; item; item = item.right) {
    if (item.deleted || !item.countable) continue;
    if (at === index) return item.content instanceof Y.ContentEmbed ? item : null;
    at += item.length;
    if (at > index) return null;
  }
  return null;
}

/** Whether the visible character at `index` is an embed that names a registry node. */
export function namesNode(text: Y.Text | null, index: number): boolean {
  const content = text && embedItemAt(text, index)?.content;
  return (
    content instanceof Y.ContentEmbed &&
    typeof (content.embed as { n?: unknown } | null)?.n === 'string'
  );
}

/** Where a live item stands in a text's visible content, or null when it is not there. */
export function positionOfItem(text: Y.Text, target: Y.Item): number | null {
  let at = 0;
  for (let item = text._start; item; item = item.right) {
    if (item === target) return item.deleted ? null : at;
    if (!item.deleted && item.countable) at += item.length;
  }
  return null;
}

/** Delete one item of a text, as `deleteContent` does, without touching its neighbors. */
export function deleteItem(text: Y.Text, item: Y.Item): void {
  const doc = text.doc;
  if (!doc || item.deleted) return;
  Y.transact(doc, (transaction) => item.delete(transaction));
  if (text._searchMarker) text._searchMarker.length = 0;
}

/** The ID of one Yjs item: the client that wrote it and its clock. */
export interface ItemId {
  readonly client: number;
  readonly clock: number;
}

/** The first item of a shared type, deleted items included. */
export function firstItem<Event>(type: Y.AbstractType<Event>): Y.Item | null {
  return type._start;
}

/**
 * The struct that holds `id`: an item, or a collected struct once garbage collection merged
 * it. Null when this replica has no struct for the ID.
 */
export function structAt(doc: Y.Doc, id: ItemId): Y.Item | null {
  let struct: Y.AbstractStruct;
  try {
    struct = Y.getItem(doc.store, Y.createID(id.client, id.clock));
  } catch {
    return null;
  }
  return struct instanceof Y.Item ? struct : null;
}

/** How often one entry can be undone and restored before the search for it stops. */
const MAX_RESTORES = 64;

/** The live entry that holds what `id` inserted: an undo or redo writes it again elsewhere. */
export function liveEntry(
  doc: Y.Doc,
  id: ItemId
): { readonly item: Y.Item; readonly offset: number } | null {
  let at = id;
  for (let step = 0; step < MAX_RESTORES; step += 1) {
    const item = structAt(doc, at);
    if (!item) return null;
    const offset = at.clock - item.id.clock;
    if (!item.redone) return item.deleted ? null : { item, offset };
    at = { client: item.redone.client, clock: item.redone.clock + offset };
  }
  return null;
}

/** The items this replica wrote since its clock stood at `from`, in clock order. */
export function* itemsWrittenSince(doc: Y.Doc, from: number): Generator<Y.Item> {
  const client = doc.clientID;
  const to = Y.getState(doc.store, client);
  for (let clock = from; clock < to;) {
    const struct: Y.AbstractStruct = Y.getItem(doc.store, Y.createID(client, clock));
    clock = struct.id.clock + struct.length;
    if (struct instanceof Y.Item) yield struct;
  }
}

/** The items a transaction added, from every client, in clock order per client. */
export function* itemsAddedIn(transaction: Y.Transaction): Generator<Y.Item> {
  const store = transaction.doc.store;
  for (const [client, to] of transaction.afterState) {
    for (let clock = transaction.beforeState.get(client) ?? 0; clock < to;) {
      const struct: Y.AbstractStruct = Y.getItem(store, Y.createID(client, clock));
      clock = struct.id.clock + struct.length;
      if (struct instanceof Y.Item) yield struct;
    }
  }
}

/** The first character item this replica wrote since its clock stood at `from`. */
export function firstStringWrittenSince(doc: Y.Doc, from: number): Y.Item | null {
  for (const item of itemsWrittenSince(doc, from)) {
    if (item.content instanceof Y.ContentString) return item;
  }
  return null;
}

/**
 * Insert text or an embed, and return the first item the insert wrote, so a mark can name
 * it. Null for a text that belongs to no document, which marks cannot reach.
 */
export function insertAndFind(
  text: Y.Text,
  position: number,
  content: string | object,
  attributes: Readonly<Record<string, string>>
): Y.Item | null {
  const doc = text.doc;
  const from = doc ? Y.getState(doc.store, doc.clientID) : 0;
  const wraps = attributes[KEY_WRAP];
  const first = doc && wraps ? wrapperStart(text, position, wraps) : null;
  if (doc && first) return insertInsideWrapper(doc, text, first, content, attributes);
  if (typeof content === 'string') text.insert(position, content, { ...attributes });
  else text.insertEmbed(position, content, { ...attributes });
  if (!doc) return null;
  return typeof content === 'string'
    ? firstStringWrittenSince(doc, from)
    : firstEmbedWrittenSince(doc, from);
}

/**
 * The identities of the wrappers in a `w` attribute, as one string, or null. The attribute also
 * holds their properties, which change with the value of a content control.
 */
function wrapperIds(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const wrappers: unknown = JSON.parse(value);
    if (!Array.isArray(wrappers) || wrappers.length === 0) return null;
    return JSON.stringify(wrappers.map((wrapper: { i?: unknown } | null) => wrapper?.i ?? null));
  } catch {
    return null;
  }
}

/**
 * The marker at `position` that starts the wrappers `wraps`, and the attributes that hold right
 * after it. Null when the text before is already in them, or none start there.
 *
 * The first such marker counts. The markers of a placeholder can follow it, and the undo of the
 * deletion that the placeholder stands for takes them away. Null too when the wrappers start a
 * second time behind deleted text: a deletion that began in front of them put the first marker
 * there, and its undo would show that text inside them.
 */
function wrapperStart(
  text: Y.Text,
  position: number,
  wraps: string
): { marker: Y.Item; held: ReadonlyMap<string, unknown> } | null {
  const wanted = wrapperIds(wraps);
  if (!wanted) return null;
  const held = new Map<string, unknown>();
  let left = position;
  for (let item = text._start; item; item = item.right) {
    if (item.deleted) continue;
    if (item.content instanceof Y.ContentFormat) {
      const { key, value } = item.content;
      held.set(key, value);
      if (left === 0 && key === KEY_WRAP && wrapperIds(value) === wanted)
        return startsAgain(item, wanted) ? null : { marker: item, held };
    } else if (item.countable) {
      if (item.length > left) return null;
      left -= item.length;
      if (left === 0 && wrapperIds(held.get(KEY_WRAP)) === wanted) return null;
    }
  }
  return null;
}

/** Whether the wrappers that `marker` starts end and start again before the next text outside. */
function startsAgain(marker: Y.Item, wanted: string): boolean {
  let ended = false;
  for (let item = marker.right; item; item = item.right) {
    if (item.deleted) continue;
    if (item.content instanceof Y.ContentFormat) {
      if (item.content.key !== KEY_WRAP) continue;
      const inside = wrapperIds(item.content.value) === wanted;
      if (inside && ended) return true;
      ended = !inside;
    } else if (item.countable && ended) return false;
  }
  return false;
}

/**
 * Insert at the start of a wrapper, after the marker that starts it, and return the item.
 *
 * Yjs puts content with other attributes in front of that marker, directly behind the text
 * before the wrapper. Text that a peer types there at the same time then has the same origin, so
 * the client order alone decided whether it stands before or after a content control (`w:sdt`,
 * ECMA-376 Part 1 §17.5.2.31) that it was typed in front of.
 */
function insertInsideWrapper(
  doc: Y.Doc,
  text: Y.Text,
  start: { marker: Y.Item; held: ReadonlyMap<string, unknown> },
  content: string | object,
  attributes: Readonly<Record<string, string>>
): Y.Item {
  const inserted = Y.transact(doc, (transaction) => {
    const held = new Map(start.held);
    let last = start.marker;
    // Pass deleted text and equal markers, as Yjs does for the next typed letter. Otherwise text
    // that an undo restores there would stand between the two letters.
    for (let next = last.right; next; next = next.right) {
      if (!next.deleted) {
        if (!(next.content instanceof Y.ContentFormat)) break;
        const { key, value } = next.content;
        if ((attributes[key] ?? null) !== (value ?? null)) break;
        held.set(key, value);
      }
      last = next;
    }
    const changed: [key: string, value: unknown, before: unknown][] = [];
    for (const key of new Set([...held.keys(), ...Object.keys(attributes)])) {
      const value = attributes[key] ?? null;
      const before = held.get(key) ?? null;
      if (value !== before) changed.push([key, value, before]);
    }
    for (const [key, value] of changed)
      last = insertMarker(transaction, text, last, last.right, key, value);
    const value =
      typeof content === 'string' ? new Y.ContentString(content) : new Y.ContentEmbed(content);
    const written = insertItem(transaction, text, last, last.right, value);
    last = written;
    for (const [key, , before] of changed)
      last = insertMarker(transaction, text, last, last.right, key, before);
    return written;
  });
  // Yjs caches index positions while it edits a text; this insert bypassed that bookkeeping.
  if (text._searchMarker) text._searchMarker.length = 0;
  return inserted;
}

/** The first embed this replica wrote since its clock stood at `from`, or null. */
export function firstEmbedWrittenSince(doc: Y.Doc, from: number): Y.Item | null {
  for (const item of itemsWrittenSince(doc, from)) {
    if (item.content instanceof Y.ContentEmbed) return item;
  }
  return null;
}

/** The key under which a shared type sits in its parent map, or null in an array or a root. */
export function fieldOf<Event>(type: Y.AbstractType<Event>): string | null {
  return type._item?.parentSub ?? null;
}

/**
 * The item that holds a shared type, or null for a root type, a type not yet integrated, or a
 * value that is no shared type (an item's parent can also be an ID).
 */
export function holderItem(value: unknown): Y.Item | null {
  return value instanceof Y.AbstractType ? value._item : null;
}

/** The ID of the item that holds a shared type, or null before it is integrated. */
export function itemIdOf<Event>(type: Y.AbstractType<Event>): ItemId | null {
  return type._item?.id ?? null;
}

/** The most writes of one map key that a search passes. */
const MAX_WRITES = 64;

/** The writes of `key` that this replica knows, the one that counts first. Also deleted ones. */
export function* writesOf(map: object, key: string): Generator<Y.Item> {
  let item: Y.Item | null = (map as Y.Map<unknown>)._map.get(key) ?? null;
  for (let steps = 0; item && steps < MAX_WRITES; steps += 1, item = item.left) yield item;
}

/** The value `key` had before `transaction`; undefined when it had none. */
export function valueBefore(transaction: Y.Transaction, map: object, key: string): unknown {
  for (const item of writesOf(map, key)) {
    const { client, clock } = item.id;
    if (clock >= (transaction.beforeState.get(client) ?? 0)) continue;
    const deletedNow = transaction.deleteSet.clients
      .get(client)
      ?.some((range) => clock >= range.clock && clock < range.clock + range.len);
    if (item.deleted && !deletedNow) return undefined;
    return item.content instanceof Y.ContentAny ? item.content.arr[0] : undefined;
  }
  return undefined;
}

/**
 * The item of a map key, deleted or not. Undefined when the key never reached this replica:
 * Yjs keeps a deleted value as a deleted item, while a key whose update has not arrived has
 * no item at all.
 */
export function mapEntry<Value>(map: Y.Map<Value>, key: string): Y.Item | undefined {
  return map._map.get(key);
}

/** Where the updates that wait for a session's document are, and what its IDs are there. */
interface WaitingRoom {
  readonly room: Y.Doc;
  readonly mapId: (id: Y.ID) => Y.ID;
}
const waitingRooms = new WeakMap<Y.Doc, WaitingRoom>();

/**
 * Read from `room` which updates wait for `doc`. A session's own document holds only what the
 * room applied (`compact/bridge.ts`), so nothing waits in it. `mapId` gives the document's ID
 * of an item in the room.
 */
export function readWaitingFrom(doc: Y.Doc, room: Y.Doc, mapId: (id: Y.ID) => Y.ID): void {
  waitingRooms.set(doc, { room, mapId });
  waitingItems.delete(doc);
}

const roomOf = (doc: Y.Doc): Y.Doc => waitingRooms.get(doc)?.room ?? doc;

/** The identity of the parked update also determines whether a room reader can be reused. */
export function pendingUpdate(doc: Y.Doc): Uint8Array | null {
  return roomOf(doc).store.pendingStructs?.update ?? null;
}

/** The items of a document's waiting update, and the update they were read from. */
const waitingItems = new WeakMap<Y.Doc, { update: Uint8Array; items: readonly Y.Item[] }>();

/** Whether Yjs holds an update that waits on updates that have not arrived. */
export function holdsPendingUpdate(doc: Y.Doc): boolean {
  return roomOf(doc).store.pendingStructs !== null;
}

/**
 * The items Yjs holds back because they wait on updates that have not arrived. The same list
 * until the update that waits changes.
 */
export function pendingItems(doc: Y.Doc): readonly Y.Item[] {
  const update = roomOf(doc).store.pendingStructs?.update;
  if (!update) return NO_ITEMS;
  const known = waitingItems.get(doc);
  if (known?.update === update) return known.items;
  const items: Y.Item[] = [];
  const mapId = waitingRooms.get(doc)?.mapId ?? ((id: Y.ID) => id);
  try {
    // Yjs keeps the pending structs in the version 2 update encoding.
    for (const struct of Y.decodeUpdateV2(update).structs) {
      if (!(struct instanceof Y.Item)) continue;
      struct.origin &&= mapId(struct.origin);
      struct.rightOrigin &&= mapId(struct.rightOrigin);
      if (struct.parent instanceof Y.ID) struct.parent = mapId(struct.parent);
      items.push(struct);
    }
  } catch {
    // An update Yjs itself parked is well formed; a failure here means nothing is known.
  }
  waitingItems.set(doc, { update, items });
  return items;
}
const NO_ITEMS: readonly Y.Item[] = [];

/**
 * Whether Yjs holds back part of what a replica received.
 *
 * Updates from several peers can arrive out of order. Yjs applies at once the deletions of
 * an update and holds back its insertions until what they depend on arrives. Meanwhile
 * shared state can lack a record a text embeds, or an attribute a peer replaced. That
 * state is incomplete, not broken, and the update that completes it arrives later.
 */
export function awaitingUpdates(doc: Y.Doc): boolean {
  const { pendingStructs, pendingDs } = roomOf(doc).store;
  return pendingStructs !== null || pendingDs !== null;
}

/** The keys a transaction changed in one shared type, or null when it changed none. */
export function changedKeysOf(
  transaction: Y.Transaction,
  type: object
): ReadonlySet<string | null> | null {
  for (const [changed, keys] of transaction.changed) if (changed === type) return keys;
  return null;
}

/** The runs of item ids a delete set holds, such as a history step's insertions. */
export function deleteSetRuns(
  deleteSet: unknown
): { readonly client: number; readonly clock: number; readonly length: number }[] {
  const clients = (deleteSet as { clients?: unknown } | null)?.clients;
  if (!(clients instanceof Map)) return [];
  const runs: { client: number; clock: number; length: number }[] = [];
  for (const [client, items] of clients as Map<number, { clock: number; len: number }[]>) {
    for (const item of items) runs.push({ client, clock: item.clock, length: item.len });
  }
  return runs;
}

/**
 * The items a delete set covers, each with the clocks of it that the set covers. Yjs collects a
 * struct whose content nobody needs, such as a map write that a concurrent write of the same key
 * replaced. A collected struct holds no item, and the items after it still count.
 */
export function* itemsIn(
  doc: Y.Doc,
  deleteSet: unknown
): Generator<{ readonly item: Y.Item; readonly from: number; readonly to: number }> {
  for (const { client, clock, length } of deleteSetRuns(deleteSet)) {
    const end = clock + length;
    for (let from = clock; from < end;) {
      let struct: Y.AbstractStruct;
      try {
        struct = Y.getItem(doc.store, Y.createID(client, from));
      } catch {
        break;
      }
      const to = Math.min(struct.id.clock + struct.length, end);
      if (struct instanceof Y.Item) yield { item: struct, from, to };
      from = to;
    }
  }
}

/** Whether two IDs are both set and equal. */
export function sameId(left: Y.ID | null, right: Y.ID | null): boolean {
  return left !== null && right !== null && Y.compareIDs(left, right);
}

/** How many removed entries `originPasses` passes. */
const MAX_REMOVED_ORIGINS = 64;

/**
 * Whether `item`'s left origin is `origin`, or a removed entry of the same parent whose own
 * left origin is, passing removed entries only.
 */
export function originPasses(item: Y.Item, origin: Y.ID | null): boolean {
  const doc = item.parent instanceof Y.AbstractType ? item.parent.doc : null;
  let at = item.origin;
  for (let steps = 0; at && doc && steps < MAX_REMOVED_ORIGINS; steps += 1) {
    if (sameId(at, origin)) return true;
    const left = structAt(doc, at);
    if (!left || !left.deleted || left.parent !== item.parent) return false;
    at = left.origin;
  }
  return false;
}
