/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * A paragraph split off a paragraph that an undo took out shows after the paragraph the undo
 * put back in its place.
 *
 * A paste over a selection joins the paragraphs (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22) it
 * covers and lists a new paragraph with the joined text's tail. A peer splits that new
 * paragraph, and lists its own paragraph right after it. The undo of the paste takes the new
 * paragraph out and lists the joined paragraphs again, each right before its own removed
 * entry. That entry comes after the peer's paragraph in the child array, so Yjs lists the
 * joined paragraphs after it, while the peer's paragraph holds a tail of their text.
 * Example: pasting `X`, `Y` over `b` to `c` of `ab`, `cdef` gives `aX`, `Ydef`; a peer splits
 * that into `Yd`, `ef`. The undo shows `ab`, `cd`, `ef`; without this rule, `ab`, `ef`, `cd`.
 *
 * The peer's paragraph names, in its split points (`split-points.ts`), each paragraph whose
 * text it took a tail of. When an undo unlisted the paragraph it was split off, which keeps
 * that paragraph's record, and a paragraph its points name is listed after it with only
 * paragraphs listed again between them, it shows right after that paragraph. So does a
 * paragraph split off a paragraph that a later undo or redo lists again right where the split
 * listed it after. The undo's author lists the named paragraph again; a peer's drag of
 * either paragraph shows it where the drag puts it, and a split at a paragraph's end, which
 * moved no text, stays where it is listed. A block that holds a paragraph not split off
 * inside it, as a paragraph the undo listed again, stays where it is listed. Each paragraph
 * moves with the entries listed right after it later, as a paragraph split off it, as the
 * order of concurrent split siblings moves them (`split-sibling-order.ts`). Every replica
 * reads the same item IDs, origins, deleted flags, and split points, so every replica shows
 * one order.
 */
import type * as Y from 'yjs';
import type { LogicalId } from './identity.ts';
import type { SiblingRank } from './split-sibling-order.ts';
import type { SplitPoint } from './split-points.ts';
import { isNodeMap, nodeRecordTombstoned, PACKAGE_NODES_KEY } from './schema.ts';
import { holderItem, mapEntry, structAt } from './yjs-items.ts';

/**
 * The most blocks one run of moving blocks spans. A run is the paragraphs one undo lists
 * again and those split off them, so it is short; a longer one stays as it is. This keeps
 * each read linear in the listing, also for a state a peer crafted. Every replica reads the
 * same blocks, so every replica applies the limit alike.
 */
export const MAX_RELISTED_RUN_BLOCKS = 64;

/** Consecutive listed paragraphs: the first one and those listed right after it later. */
interface Block {
  readonly ids: LogicalId[];
  readonly items: Y.Item[];
  /** Whether the first one lists its paragraph again right before its removed entry. */
  readonly beforeRemoved: boolean;
}

/**
 * The most removed entries `listedAgain` walks back. Each is an earlier undo or redo of the
 * same paragraph, so a real chain is short; the limit keeps a crafted state cheap to read.
 * Every replica reads the same IDs, so every replica applies the limit alike.
 */
const MAX_RELISTING_CHAIN = 8;

/**
 * Whether `item` lists a paragraph again right before a removed entry, as an undo or redo
 * does: its right origin is removed, and the paragraph's record is older than that entry and
 * by the same author, so that entry listed it. A paragraph listed there anew, as a split made
 * later, has a record that came with its first entry. A collected entry keeps its ID and its
 * deleted flag, so every replica reads this alike. Unlike the concurrent sibling rule's test,
 * the paragraph need not be a split: an undo lists a joined paragraph of the document again.
 *
 * The removed entry can itself be an earlier relisting by another participant: a peer's undo
 * lists a joined paragraph again, then a paste takes that entry out, and the undo of the paste
 * lists the paragraph a third time, right before the peer's entry (Yjs `redoItem`). The peer's
 * entry went in right before the entry it listed again, so the walk follows right origins
 * through removed entries to the entry the record's author wrote.
 */
function listedAgain(item: Y.Item, doc: Y.Doc, nodes: Y.Map<unknown>): boolean {
  const ids = item.content.getContent() as LogicalId[];
  if (ids.length !== 1) return false;
  const record = mapEntry(nodes, ids[0] as string);
  if (record === undefined) return false;
  let removed = item.rightOrigin;
  for (let step = 0; removed && step < MAX_RELISTING_CHAIN; step += 1) {
    const entry = structAt(doc, removed);
    if (entry?.deleted !== true) return false;
    if (record.id.client === removed.client && record.id.clock < removed.clock) return true;
    removed = entry.rightOrigin;
  }
  return false;
}

/**
 * Whether `source`, the paragraph the first paragraph of `block` was split off, is listed
 * again right where it was when that split listed `block` after it. An undo or redo puts the
 * new entry right before the removed one (Yjs `redoItem`), and the split listed `block` right
 * after that removed entry, so both name it. A move that lists the paragraph before another
 * removed entry names another one. IDs and origins outlast a collected entry's content, so
 * every replica reads this alike.
 */
function relistedBehind(block: Block, sourceBlock: Block, source: LogicalId): boolean {
  const after = block.items[0]!.origin;
  const before = sourceBlock.items[0]!.rightOrigin;
  return (
    sourceBlock.beforeRemoved &&
    sourceBlock.ids[0] === source &&
    !!after &&
    !!before &&
    after.client === before.client &&
    after.clock === before.clock
  );
}

/**
 * The paragraph record whose text a character was first written in, by its identity
 * (`client:clock`), or null. A collected character keeps its item and its parent text.
 */
function firstMovedIn(doc: Y.Doc, identity: string): Y.Map<unknown> | null {
  const match = /^(\d+):(\d+)$/.exec(identity);
  if (!match) return null;
  const item = structAt(doc, { client: Number(match[1]), clock: Number(match[2]) });
  const record = item ? holderItem(item.parent)?.parent : null;
  return isNodeMap(record) ? record : null;
}

/**
 * The live entries of a child array, in blocks: each entry, with the entries whose left
 * origin is in the block, unless they list a paragraph again.
 */
function blocksOf(items: readonly Y.Item[], doc: Y.Doc, nodes: Y.Map<unknown>): Block[] {
  const blocks: Block[] = [];
  // The block of each live item, so a follower is found in one lookup.
  const blockOf = new Map<Y.Item, number>();
  for (const item of items) {
    if (item.deleted) continue;
    const ids = item.content.getContent() as LogicalId[];
    const again = listedAgain(item, doc, nodes);
    const left = item.origin ? structAt(doc, item.origin) : null;
    const current = blocks.at(-1);
    if (!again && current && left && blockOf.get(left) === blocks.length - 1) {
      current.ids.push(...ids);
      current.items.push(item);
      blockOf.set(item, blocks.length - 1);
      continue;
    }
    blockOf.set(item, blocks.length);
    blocks.push({ ids: [...ids], items: [item], beforeRemoved: again });
  }
  return blocks;
}

/**
 * Ranks for the paragraphs that move by this rule, numbered from group `after + 1`, or null.
 * `items` is the child array's items in list order, deleted ones too; a run with a child that
 * `ranked` already orders stays as it is.
 */
export function relistedSourceRanks(
  items: readonly Y.Item[],
  doc: Y.Doc | null,
  pointsOf: (id: LogicalId) => readonly SplitPoint[],
  ranked: ReadonlyMap<LogicalId, SiblingRank> | null,
  after: number
): Map<LogicalId, SiblingRank> | null {
  if (!doc) return null;
  // Most listings have no paragraph whose last split source is gone or listed after it: read
  // nothing more.
  const at = new Map<LogicalId, number>();
  for (const item of items)
    if (!item.deleted)
      for (const id of item.content.getContent() as LogicalId[])
        if (!at.has(id)) at.set(id, at.size);
  const out = [...at].some(([id, position]) => {
    const last = pointsOf(id).at(-1);
    return last !== undefined && (at.get(last.source) ?? Infinity) > position;
  });
  if (!out) return null;
  const nodes = doc.getMap<unknown>(PACKAGE_NODES_KEY);
  const blocks = blocksOf(items, doc, nodes);
  const blockOf = new Map<LogicalId, number>();
  let count = 0;
  blocks.forEach((block, index) => {
    for (const id of block.ids) {
      blockOf.set(id, index);
      count += 1;
    }
  });
  if (blockOf.size < count) return null;
  // Whether each paragraph after the first one of the block at `index` was split off a
  // paragraph before it in that block. A block lists consecutive paragraphs, so the listed
  // positions compare them in one lookup each.
  const splitOffWithin = (index: number): boolean =>
    blocks[index]!.ids.every((id, place) => {
      if (place === 0) return true;
      const source = pointsOf(id).at(-1)?.source;
      return (
        source !== undefined &&
        blockOf.get(source) === index &&
        (at.get(source) ?? Infinity) < (at.get(id) ?? -1)
      );
    });
  // For each block whose first paragraph's last split source is listed in a later block, that
  // block; when that source is gone, the later block that holds the paragraph its points name
  // last. A block moves only with paragraphs split off its own paragraphs (`splitOffWithin`). A
  // paragraph listed after it for another reason, as one an undo listed again, keeps its place.
  const target = new Map<number, number>();
  blocks.forEach((block, index) => {
    const points = pointsOf(block.ids[0]!);
    const last = points.at(-1);
    // A split at the end of a paragraph (`…+`) moved no text: its paragraph holds no tail of
    // the text the rule places, and stays where it is listed.
    if (!last || last.at.endsWith('+')) return;
    const own = blockOf.get(last.source);
    if (own !== undefined) {
      if (own > index && relistedBehind(block, blocks[own]!, last.source) && splitOffWithin(index))
        target.set(index, own);
      return;
    }
    // A source an undo unlisted keeps a live record; one a participant deleted moves nothing,
    // as a paragraph split off it and then dragged shows where the drag put it.
    const record = nodes.get(last.source);
    if (!isNodeMap(record) || nodeRecordTombstoned(record)) return;
    // A split that moved only text the source was written with, as the text a paste typed,
    // moved no tail of the paragraph its points name: it stays where it is listed.
    if (firstMovedIn(doc, last.at) === record) return;
    // The split listed the paragraph right after the source's entry, which the undo removed,
    // and the source's author wrote that entry with its record. A drag lists it elsewhere.
    const after = block.items[0]!.origin;
    const written = mapEntry(nodes, last.source);
    if (!after || !written || after.client !== written.id.client) return;
    if (structAt(doc, after)?.deleted !== true) return;
    for (let at = points.length - 2; at >= 0; at -= 1) {
      const source = blockOf.get(points[at]!.source);
      if (source === undefined) continue;
      // The undo that unlisted the source lists the named paragraph again, as its author, after
      // it wrote the source. A peer's drag of that paragraph lists it as the peer.
      const relisted = blocks[source]!.items[0]!.id;
      if (
        source > index &&
        blocks[source]!.beforeRemoved &&
        relisted.client === written.id.client &&
        relisted.clock > written.id.clock &&
        splitOffWithin(index)
      )
        target.set(index, source);
      return;
    }
  });
  if (target.size === 0) return null;
  // Whether the block at `index` was split off a paragraph of a block from `start` on, before
  // it: it stays right after that paragraph's block, where its author listed it.
  const splitOffEarlier = (index: number, start: number): boolean => {
    const source = pointsOf(blocks[index]!.ids[0]!).at(-1)?.source;
    const block = source === undefined ? undefined : blockOf.get(source);
    return block !== undefined && block >= start && block < index;
  };
  let ranks: Map<LogicalId, SiblingRank> | null = null;
  let group = after;
  for (let start = 0; start < blocks.length; start += 1) {
    if (!target.has(start)) continue;
    // The run from this block to the last block a moving block of it names. Between them
    // stand only blocks listed again and other moving blocks.
    let end = target.get(start)!;
    let fits = true;
    for (let at = start + 1; at <= end && fits; at += 1) {
      if (at - start >= MAX_RELISTED_RUN_BLOCKS) fits = false;
      else if (target.has(at)) end = Math.max(end, target.get(at)!);
      else if (!blocks[at]!.beforeRemoved && !splitOffEarlier(at, start)) fits = false;
    }
    for (let at = start; at <= end && fits; at += 1)
      if (blocks[at]!.ids.some((id) => ranked?.has(id))) fits = false;
    if (!fits) continue;
    // Each moving block goes right after the block it names, in listed order.
    const namedBy = new Map<number, number[]>();
    for (let moved = start; moved <= end; moved += 1) {
      const named = target.get(moved);
      if (named === undefined) continue;
      const list = namedBy.get(named);
      if (list) list.push(moved);
      else namedBy.set(named, [moved]);
    }
    // Each block names a later one, so the blocks form trees: walk each one with a stack, as
    // a peer's state can make them deep.
    const order: number[] = [];
    for (let root = start; root <= end; root += 1) {
      if (target.has(root)) continue;
      const stack = [root];
      while (stack.length > 0) {
        const at = stack.pop()!;
        order.push(at);
        const moved = namedBy.get(at) ?? [];
        for (let next = moved.length - 1; next >= 0; next -= 1) stack.push(moved[next]!);
      }
    }
    const runStart = start;
    start = end;
    if (order.length !== end - runStart + 1 || order.every((at, i) => at === runStart + i)) {
      continue;
    }
    group += 1;
    ranks ??= new Map();
    let rank = 0;
    for (const at of order)
      for (const id of blocks[at]!.ids) ranks.set(id, { group, rank: rank++ });
  }
  return ranks;
}
