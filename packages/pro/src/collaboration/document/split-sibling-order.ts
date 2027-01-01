/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * The order of paragraphs that two peers' splits of one paragraph added at the same place.
 *
 * Each split lists its new paragraph right after the paragraph it splits. When two peers split
 * one paragraph at once, both new paragraphs go in at that one place, and Yjs orders them by
 * client ID, not by where each split fell. The paragraph that holds the later tail can then
 * come first: its text is all of the other's text too, so the earlier tail showed in the
 * later paragraph, and the earlier paragraph showed nothing.
 *
 * Each new paragraph holds moved copies of its tail. When one paragraph holds the first
 * character another paragraph copied, after characters of its own, its split fell earlier, so
 * it comes first. Only paragraphs a parent lists side by side, inserted concurrently at the
 * same place, are reordered, and only by what every replica reads alike: item IDs and order,
 * and the marks that name what each insert copies. Each paragraph moves with the items listed
 * after it later from its own place, such as a paragraph split off it, and the projection of a
 * local edit lists a new paragraph beside such a sibling right after the one shown before it.
 * The materializer, the projection of local edits, and the document order that decides where
 * a copy shows all use this one rule.
 */
import * as Y from 'yjs';
import { composeSplitRanks, showGroupsInRankOrder, type SplitRunOrder } from './split-run-ranks.ts';
import type { LogicalId } from './identity.ts';
import { firstItem, mapEntry, originPasses, sameId, structAt } from './yjs-items.ts';
import type { Identity } from './paragraph-text-identity.ts';
import { childArrayOf, PACKAGE_NODES_KEY } from './schema.ts';
import { inItem, splitAtIn, splitEntryOf, splitPointsOf, type SplitPoint } from './split-points.ts';
import { relistedSourceRanks } from './split-relisted-order.ts';
import {
  copiedIdentities,
  copiesOf,
  headId,
  identityArrived,
  orderOf,
  splitKeys,
  type Block,
} from './split-sibling-run-order.ts';

/** Where one listed child stands in a group of concurrent split siblings. */
export interface SiblingRank {
  /** The group: siblings of one group are reordered among themselves only. */
  readonly group: number;
  /** Its place in the group, first is 0. */
  readonly rank: number;
}

/**
 * One run of concurrent split siblings after the paragraph they split: the run's paragraphs
 * as shown, with the first paragraph of each block in `heads` and every one in `shown`.
 */
export interface SiblingGroup {
  readonly source: LogicalId;
  readonly heads: readonly LogicalId[];
  readonly shown: readonly LogicalId[];
  /** For each paragraph, the one its author listed it right after: the source or a sibling. */
  readonly before: ReadonlyMap<LogicalId, LogicalId>;
}

/** The ranks of the children of one parent that move, or null when none does. */
export type SiblingRanks = ReadonlyMap<LogicalId, SiblingRank> | null;

const idKey = (id: Y.ID | null): string => (id ? `${id.client}:${id.clock}` : '-');
const originsKey = (item: Y.Item): string => `${idKey(item.origin)} ${idKey(item.rightOrigin)}`;

/**
 * The concurrent split siblings of a parent's child array that the rule moves, with their
 * ranks. `textOf` gives a child's paragraph text, or null for a child that is no paragraph.
 */
export function splitSiblingRanks(
  children: Y.Array<LogicalId>,
  textOf: (id: LogicalId) => Y.Text | null,
  /** Collects every paragraph the order of a concurrent run reads, moved or not. */
  heads: LogicalId[] = [],
  /** The split points recorded on a paragraph (`split-points.ts`). */
  pointsOf: (id: LogicalId) => readonly SplitPoint[] = () => [],
  /** Collects every concurrent run that follows a listed paragraph, moved or not. */
  groups: SiblingGroup[] = [],
  /** Collects the characters an order named that this replica has not received yet. */
  missing: string[] = []
): SiblingRanks {
  const runs: SplitRunOrder[] = [];
  const firstGroup = groups.length;
  const items: Y.Item[] = [];
  const nodes = children.doc?.getMap<unknown>(PACKAGE_NODES_KEY) ?? null;
  // Items that went in at one place at once have the same two origins. Only such items start
  // a group, so a listing without concurrent inserts is read once.
  const sharing = new Map<string, number>();
  /** The item that lists each paragraph first. */
  const firstListed = new Map<LogicalId, number>();
  for (let item = firstItem(children); item; item = item.right) {
    if (!item.deleted)
      for (const id of item.content.getContent() as LogicalId[])
        if (!firstListed.has(id)) firstListed.set(id, items.length);
    items.push(item);
    const key = originsKey(item);
    sharing.set(key, (sharing.get(key) ?? 0) + 1);
  }
  // A paragraph a split added at this place, not one a move or an undo listed here again: two
  // moves to one place share both origins too, and they show where their authors put them.
  const splitHere = (item: Y.Item): boolean => item.deleted || listedBySplit(nodes, item);
  const copies = new Map<LogicalId, ReadonlySet<Identity>>();
  const copiesOf = (id: LogicalId): ReadonlySet<Identity> => {
    let found = copies.get(id);
    if (!found) {
      const text = textOf(id);
      found = new Set(text ? copiedIdentities(text) : []);
      copies.set(id, found);
    }
    return found;
  };
  const processed = new Map<string, number>();
  for (let start = 0; start < items.length;) {
    const head = items[start]!;
    const key = originsKey(head);
    if (start < (processed.get(key) ?? 0) || sharing.get(key)! < 2 || !splitHere(head)) {
      start += 1;
      continue;
    }
    // Blocks in list order: each item with the head's origins starts one, and an item whose
    // left origin is in the current block follows it.
    const blocks: Block[] = [{ head, items: [head] }];
    let end = start + 1;
    for (; end < items.length; end += 1) {
      const item = items[end]!;
      const current = blocks.at(-1)!;
      if (originsKey(item) === key && splitHere(item)) blocks.push({ head: item, items: [item] });
      else if (current.items.some((member) => inItem(item.origin, member)))
        current.items.push(item);
      else break;
    }
    if (blocks.length < 2) {
      start += 1;
      continue;
    }
    // An undo or redo puts a removed sibling back right before its own removed entry: its
    // left origin is the paragraph the run follows, its right origin is a deleted member of
    // the run, and that member listed a paragraph whose record was already there. It belongs
    // to the run, in a block of its own. A paragraph listed there anew, as a split made later
    // or a break typed at the end of the split paragraph, does not: it shows where its author
    // put it. A redo of a redo goes in right before the removed entry of the first redo, so
    // the walk passes such removed entries too. A move that lists a sibling right before its
    // own removed entry leaves it where its author put it.
    let first = start;
    let relistings = 0;
    const members = blocks.flatMap((block) => block.items);
    // Items listed after a put-back sibling later, as a paragraph split off it, sit between
    // it and its removed entry. They go with the sibling once the walk reaches it.
    let pending: Y.Item[] = [];
    for (let at = start; at > 1;) {
      const item = items[at - 1]!;
      const removed = members.find((member) => member.deleted && inItem(item.rightOrigin, member));
      if (!removed) {
        // A later split of the put-back sibling, earlier in it, goes in right before the
        // paragraph an earlier split put after it.
        const splitAgain =
          pending.some((follower) => inItem(item.rightOrigin, follower)) &&
          !(item.origin && head.origin && Y.compareIDs(item.origin, head.origin));
        if (!splitAgain) break;
        at -= 1;
        pending.unshift(item);
        continue;
      }
      at -= 1;
      if (item.deleted) {
        members.push(item);
        continue;
      }
      // Its left origin is the paragraph the run follows, also when a paragraph listed later
      // went in between, as a split at the start of that paragraph puts one. A redo puts it
      // after its left neighbor of that time: before its own entry in the run, that can be
      // the removed entry of another run at the same place.
      const own = blocks.some((block) => block.items.includes(removed));
      if (!(own ? originPasses(item, head.origin) : sameId(item.origin, head.origin))) {
        pending.unshift(item);
        continue;
      }
      if (!listedAgain(nodes, item, removed)) break;
      const block: Block = { head: item, items: [item] };
      for (const follower of pending)
        if (block.items.some((member) => inItem(follower.origin, member)))
          block.items.push(follower);
      // A listed item that follows no paragraph of the block is not the block's.
      if (block.items.length !== pending.length + 1) break;
      pending = [];
      blocks.unshift(block);
      relistings += 1;
      first = at;
    }
    for (const block of blocks)
      for (const item of block.items)
        if (!item.deleted) for (const id of item.content.getContent()) heads.push(id as LogicalId);
    const idsOf = (list: readonly Block[]): LogicalId[] =>
      list.flatMap((block) =>
        block.items
          .filter((item) => !item.deleted)
          .flatMap((item) => item.content.getContent() as LogicalId[])
      );
    const listed = idsOf(blocks);
    // A paragraph an undo or redo put back in the run stands for its block as a split does.
    const relisted = new Set(blocks.slice(0, relistings).map((block) => block.head));
    const keyed = blocks.flatMap((block) =>
      block.items
        .filter((item) => !item.deleted)
        .flatMap((item) =>
          (item.content.getContent() as LogicalId[]).map(
            (id, at) => (at === 0 && relisted.has(item)) || splitAt(nodes, id, item, at)
          )
        )
    );
    // The entry its author listed each paragraph right after.
    const originIds: (string | null)[] = [];
    for (const block of blocks)
      for (const item of block.items) {
        if (item.deleted) continue;
        const count = item.content.getContent().length;
        for (let at = 0; at < count; at += 1) {
          const left =
            at > 0 ? { client: item.id.client, clock: item.id.clock + at - 1 } : item.origin;
          originIds.push(left ? `${left.client}:${left.clock}` : null);
        }
      }
    // Whether each listed paragraph went in right before a member of the run: its author
    // saw that member, so it stays with the paragraph listed before it. An undo or redo that
    // goes in right before its own removed entry stands for the split it puts back.
    const saw = blocks.flatMap((block) =>
      block.items
        .filter((item) => !item.deleted)
        .flatMap((item) =>
          (item.content.getContent() as LogicalId[]).map(
            (_, at) =>
              at === 0 &&
              !relisted.has(item) &&
              members.some(
                (member) =>
                  inItem(item.rightOrigin, member) &&
                  !(member.deleted && listedAgain(nodes, item, member))
              )
          )
        )
    );
    const blockOf = blocks.flatMap((block, index) => idsOf([block]).map(() => index));
    const byText = orderOf(
      blocks,
      textOf,
      children.doc,
      pointsOf,
      missing,
      (item) => relisted.has(item) || listedBySplit(nodes, item)
    );
    // A run that lists a paragraph twice, as two concurrent moves into it do, keeps its
    // listed order: which listing shows could change with any later edit of the run.
    const twice = new Set(listed).size < listed.length;
    const order = twice
      ? null
      : (idsByPoints(
          listed,
          keyed,
          saw,
          originIds,
          blockOf,
          pointsOf,
          children.doc,
          missing,
          textOf,
          copiesOf
        ) ?? (byText ? idsOf(byText) : null));
    const shown = order ?? listed;
    const source = items[first - 1];
    const sourceId =
      source && !source.deleted && inItem(head.origin, source)
        ? (source.content.getContent() as LogicalId[])[head.origin!.clock - source.id.clock]
        : undefined;
    if (sourceId !== undefined) {
      const heads = new Set(
        blocks.filter((block) => !block.head.deleted).map((b) => headId(b.head))
      );
      const before = new Map<LogicalId, LogicalId>();
      for (const block of blocks) {
        let previous = sourceId;
        for (const id of idsOf([block])) {
          before.set(id, previous);
          previous = id;
        }
      }
      groups.push({ source: sourceId, heads: shown.filter((id) => heads.has(id)), shown, before });
    }
    const moves = order !== null && order.some((id, at) => listed[at] !== id);
    // A later run can enclose an earlier one when an undo relists its first paragraph.
    // Record both, including a nested run that already has the right listed order.
    const right = items[end];
    const boundary =
      right && !right.deleted && inItem(head.rightOrigin, right)
        ? (right.content.getContent()[head.rightOrigin!.clock - right.id.clock] as LogicalId)
        : undefined;
    if (!twice)
      runs.push({ first, end, shown, moves, ordered: order !== null, source: sourceId, boundary });
    if (moves) processed.set(key, end);
    start += 1;
  }
  const composed = composeSplitRanks(runs, firstListed);
  showGroupsInRankOrder(groups, firstGroup, composed);
  // The composed groups are numbered by run, so the relisted groups start after the last run.
  const relisted = relistedSourceRanks(items, children.doc, pointsOf, composed, runs.length);
  if (!relisted) return composed;
  const ranks = new Map<LogicalId, SiblingRank>(composed ?? []);
  for (const [id, rank] of relisted) ranks.set(id, rank);
  return ranks;
}

/**
 * The paragraphs of one concurrent run in the order of their split points, or null when they
 * do not all name a split of one paragraph. Each paragraph goes by where its own last split
 * fell, so pieces that several peers split off at once, each peer's later pieces split off its
 * earlier ones included, interleave in text order. When those splits do not all stand in one
 * live text, as a split of text typed after the first split, each paragraph goes by its split
 * of that one paragraph; paragraphs with one split point, as
 * a paragraph and the paragraph that took its split points, keep their listed order.
 *
 * Two paragraphs can fall at one place: a break at the end of the paragraph the run follows
 * and a break at the end of a sibling that took that paragraph's last character both fall
 * after that character. Such a tie goes by where each one's block shows, so a paragraph split
 * off a sibling stays with it, and then by the listed order.
 */
function idsByPoints(
  listed: readonly LogicalId[],
  /** Whether each listed paragraph is a split at its entry (`splitAt`). */
  keyed: readonly boolean[],
  /** Whether each listed paragraph went in right before a member of the run. */
  saw: readonly boolean[],
  /** The entry each listed paragraph's author listed it right after, or null. */
  originIds: readonly (string | null)[],
  /** The block of the run that lists each paragraph, in listed order. */
  blockOf: readonly number[],
  pointsOf: (id: LogicalId) => readonly SplitPoint[],
  doc: Y.Doc | null,
  missing: string[],
  textOf: (id: LogicalId) => Y.Text | null,
  /** The characters a paragraph holds moved copies of (`copiedIdentities`). */
  copiesOf: (id: LogicalId) => ReadonlySet<Identity> = () => new Set()
): LogicalId[] | null {
  // A block a move listed after a paragraph keeps its points but follows that paragraph, and
  // so does one a move put right after a sibling, whose points it took (`split-points.ts`).
  const units: LogicalId[][] = [];
  /** The block of the run that lists each unit's first paragraph. */
  const unitBlocks: number[] = [];
  const keyOf = (id: LogicalId): string =>
    pointsOf(id)
      .map((point) => `${point.source}@${point.at}`)
      .join('\n');
  /** The points of the paragraph listed at entry `entry`, or null when it is gone. */
  const keyAt = (entry: string | null): string | null => {
    if (!entry || !doc) return null;
    const [client, clock] = entry.split(':').map(Number);
    const item = structAt(doc, { client: client!, clock: clock! });
    if (!item || item.deleted) return null;
    const id = (item.content.getContent() as unknown[])[clock! - item.id.clock];
    return typeof id === 'string' ? keyOf(id as LogicalId) : null;
  };
  /** Whether the entry `entry` names was removed. */
  const goneAt = (entry: string | null): boolean => {
    if (!entry || !doc) return false;
    const [client, clock] = entry.split(':').map(Number);
    return structAt(doc, { client: client!, clock: clock! })?.deleted === true;
  };
  const unitOf = new Map<LogicalId, LogicalId[]>();
  const followers = new Set<LogicalId>();
  for (const [at, id] of listed.entries()) {
    const key = keyOf(id);
    // Points a move took from the paragraph it was put right after, in this run or not: two
    // splits at one place name the same points too, but each is listed after the one it split.
    const taken = key !== '' && keyAt(originIds[at]!) === key;
    // A paragraph split off one that follows another goes with it: its split point tells
    // where it stands in the text the follower holds, not in the run. So does a split of a
    // member at a character no other paragraph of the run holds, as a break at the end of
    // the member or text typed in it while a peer split the paragraph it came from: the text
    // order of that character tells nothing about the other members. Only when each other
    // split of the run holds its own copies: one that took another paragraph's points holds
    // none, and stands for text that paragraph held.
    const last = pointsOf(id).at(-1);
    const source = last?.source;
    const ownCharacter = (): boolean => {
      const character = last!.at.replace(/\+$/, '');
      return listed.every((other, index) => {
        if (other === id || other === source) return true;
        const held = copiesOf(other);
        return !held.has(character) && (!keyed[index] || held.size > 0);
      });
    };
    const joins =
      source !== undefined && (followers.has(source) || (unitOf.has(source) && ownCharacter()));
    // A paragraph that went in before a member stays with the paragraph its author listed it
    // after. When the paragraph listed before it is in another block and the entry it went in
    // after is gone, that is not the paragraph its author saw: it goes as if it had not seen
    // the member. So does the first one of the run when the next one is in its block; alone
    // in its block, it has no paragraph to go by, and the run has no order by points.
    const alone = at === 0 && blockOf[1] !== blockOf[0];
    const unit =
      saw[at] && (alone || blockOf[at - 1] === blockOf[at] || !goneAt(originIds[at]!))
        ? unitOf.get(listed[at - 1]!)
        : keyed[at] && !taken && !joins
          ? null
          : joins
            ? unitOf.get(source)!
            : units.at(-1);
    if (unit === undefined) return null;
    if (unit) followers.add(id);
    const into = unit ?? [];
    if (!unit) {
      units.push(into);
      unitBlocks.push(blockOf[at]!);
    }
    into.push(id);
    unitOf.set(id, into);
  }
  if (units.length < 2) return null;
  const points = units.map((unit) => pointsOf(unit[0]!));
  const places = new Map<Y.Text, Map<string, number>>();
  const sorted = (keys: readonly number[]): LogicalId[] => {
    // Where each block shows: by the key of the first unit it lists.
    const heads = new Map<number, number>();
    unitBlocks.forEach((block, index) => {
      if (!heads.has(block)) heads.set(block, index);
    });
    const blocks = [...heads.keys()].sort(
      (a, b) => keys[heads.get(a)!]! - keys[heads.get(b)!]! || a - b
    );
    const shown = new Map(blocks.map((block, rank) => [block, rank]));
    const order = units.map((_, index) => index);
    order.sort(
      (a, b) =>
        keys[a]! - keys[b]! || shown.get(unitBlocks[a]!)! - shown.get(unitBlocks[b]!)! || a - b
    );
    return order.flatMap((index) => units[index]!);
  };
  for (let at = points[0]!.length - 1; at >= 0; at -= 1) {
    const source = points[0]![at]!.source;
    const splits = points.map((list) => splitAtIn(list, source));
    if (splits.some((split) => split === null)) continue;
    const waiting = missing.length;
    const split = { text: textOf(source), copies: units.map((unit) => copiesOf(unit[0]!)) };
    const own = splitKeys(
      doc,
      points.map((list) => list.at(-1)!.at),
      places,
      missing,
      points.every((list) => list.at(-1)!.source === source) ? split : null,
      false
    );
    if (own) return sorted(own);
    if (missing.length > waiting) return null;
    const keys = splitKeys(doc, splits as string[], places, missing, split);
    return keys ? sorted(keys) : null;
  }
  return null;
}

/**
 * Whether `item` lists again the paragraph `removed` listed, as an undo or redo does, and not
 * a paragraph listed anew or a block a move put there. The undo or redo names the new entry in
 * the paragraph's split points (`relistSplitEntries`), which a move does not. A split made
 * later names its own entry as well, so the record tells it apart, because a collected entry
 * keeps no ID: the record the removed entry's author wrote before that entry is still the
 * record, and a new paragraph's record comes with its first entry, after every entry its
 * author saw.
 */
function listedAgain(nodes: Y.Map<unknown> | null, item: Y.Item, removed: Y.Item): boolean {
  if (!nodes || item.deleted || !listedBySplit(nodes, item)) return false;
  const record = mapEntry(nodes, headId(item) as string);
  return (
    record !== undefined &&
    record.id.client === removed.id.client &&
    record.id.clock < removed.id.clock
  );
}

/**
 * Whether `item` is the entry a paragraph's split points were written for (`split-points.ts`):
 * the entry a split made when it added the paragraph, or one that took a moved sibling's points.
 * A paragraph listed again by a move, an undo, or a redo names its earlier entry, and a
 * paragraph that names no split point is no split.
 */
function listedBySplit(nodes: Y.Map<unknown> | null, item: Y.Item): boolean {
  const record = nodes?.get(headId(item) as string);
  if (!(record instanceof Y.Map)) return false;
  const entry = splitEntryOf(record as Y.Map<unknown>);
  return entry !== null && inItem(entry, item);
}

/** Whether `id`, element `at` of `item`, is listed there by the entry its split points name. */
function splitAt(nodes: Y.Map<unknown> | null, id: LogicalId, item: Y.Item, at: number): boolean {
  const record = nodes?.get(id as string);
  if (!(record instanceof Y.Map)) return false;
  const entry = splitEntryOf(record as Y.Map<unknown>);
  return entry !== null && entry.client === item.id.client && entry.clock === item.id.clock + at;
}

interface OrderEntry {
  readonly ranks: SiblingRanks;
  readonly shown: readonly LogicalId[];
  /**
   * The paragraphs of the concurrent runs that held neither copies nor split points when the
   * order was read: their text can still be on its way. Usually empty.
   */
  readonly waiting: readonly LogicalId[];
  /** Their text lengths, a cheap sign that one of them changed. */
  readonly lengths: string;
  /** The concurrent runs that follow a listed paragraph. */
  readonly groups: readonly SiblingGroup[];
  /** The split characters the order named that had not arrived. Usually empty. */
  readonly missing: readonly string[];
}

/**
 * The rule's ranks per parent, read once per listing. A replica can list a paragraph before
 * its text or its marks arrive, when an update waits for another one, so a listing that did
 * not change can still need another order: `takeChanged`, which a view calls once per build,
 * reads a run again when one of its paragraphs that held nothing to order by changed length,
 * when a split character its order named arrived, or when the text or marks of a paragraph
 * one of its runs read changed (`textChanged`). Every other read, such as each comparison of
 * document order, uses the stored order.
 */
export class SplitSiblingOrders {
  private readonly built = new WeakMap<readonly LogicalId[], OrderEntry>();
  /** Parents whose last order read a concurrent run. */
  private readonly withRuns = new Set<LogicalId>();
  /** Parents whose last order found a concurrent run after a listed paragraph. */
  private readonly grouped = new Set<LogicalId>();
  /** Parents whose child array changed, with the order they showed before. */
  private readonly recheck = new Map<LogicalId, readonly LogicalId[]>();
  /** For each paragraph a concurrent run read, the parents whose stored order read it. */
  private readonly readers = new Map<LogicalId, Set<LogicalId>>();
  /** For each parent, the paragraphs its stored order read in concurrent runs. */
  private readonly membersOf = new Map<LogicalId, readonly LogicalId[]>();

  constructor(
    /** A node's shared record. */
    private readonly nodeOf: (id: LogicalId) => Y.Map<unknown> | undefined,
    private readonly textOf: (id: LogicalId) => Y.Text | null,
    /** The listing the registry last indexed for a parent; a new array when it changes. */
    private readonly listingOf: (parentId: LogicalId) => readonly LogicalId[] | undefined
  ) {}

  /** The ranks of a parent's children that move, or null. */
  ranksOf(parentId: LogicalId): SiblingRanks {
    return this.read(parentId)?.ranks ?? null;
  }

  /** The concurrent runs of split siblings among a parent's children, moved or not. */
  groupsOf(parentId: LogicalId): readonly SiblingGroup[] {
    return this.read(parentId)?.groups ?? [];
  }

  /** Parents whose last order read a concurrent run. */
  parentsWithRuns(): readonly LogicalId[] {
    for (const parentId of [...this.grouped])
      if (!this.listingOf(parentId)) this.grouped.delete(parentId);
    return [...this.grouped];
  }

  /** A parent's listing in the order the rule shows it. */
  shownChildren(parentId: LogicalId): readonly LogicalId[] | undefined {
    return this.read(parentId)?.shown ?? this.listingOf(parentId);
  }

  /**
   * Parents whose shown order changed since the last call while their listing stayed: a
   * paragraph of a concurrent run got its text or marks. A view rebuilds them, and the order
   * that decides where a moved copy shows changed with them. A parent no longer listed, or
   * whose listing changed, leaves the set until it is read again.
   */
  takeChanged(): LogicalId[] {
    const changed: LogicalId[] = [];
    for (const [parentId, shown] of this.recheck) {
      this.recheck.delete(parentId);
      const next = this.read(parentId)?.shown ?? this.listingOf(parentId);
      if (next && (next.length !== shown.length || next.some((id, at) => shown[at] !== id)))
        changed.push(parentId);
    }
    for (const parentId of [...this.withRuns]) {
      const listing = this.listingOf(parentId);
      const known = listing ? this.built.get(listing) : undefined;
      if (!listing || !known) {
        this.withRuns.delete(parentId);
        continue;
      }
      const doc = this.nodeOf(parentId)?.doc ?? null;
      const arrived = doc !== null && known.missing.some((id) => identityArrived(doc, id));
      const grew = known.waiting.length > 0 && this.lengthsKey(known.waiting) !== known.lengths;
      if (!arrived && !grew) continue;
      const next = this.build(parentId, listing);
      if (!next || next.shown.some((id, at) => known.shown[at] !== id)) changed.push(parentId);
    }
    return changed;
  }

  /**
   * A parent's child array changed. Its listing can keep the same ids, as when a peer moves a
   * block back to the index it had, while the entries that list them, and so the order the rule
   * reads, changed: the stored order goes, and `takeChanged` reports the parent if it moved.
   */
  forget(parentId: LogicalId): void {
    const listing = this.listingOf(parentId);
    const known = listing ? this.built.get(listing) : undefined;
    if (!listing || !known) return;
    this.built.delete(listing);
    if (!this.recheck.has(parentId)) this.recheck.set(parentId, known.shown);
  }

  /**
   * A paragraph's text, or the marks of its characters, changed. A run orders its members by
   * the moved copies each one holds, and a peer's update can bring copies to a member that
   * already held some, with no change to the listing. Each parent whose stored order read the
   * paragraph is read again, and `takeChanged` reports it if it moved.
   */
  textChanged(paragraphId: LogicalId): void {
    for (const parentId of this.readers.get(paragraphId) ?? []) this.forget(parentId);
  }

  /** Record which paragraphs a parent's stored order read, replacing what it read before. */
  private noteMembers(parentId: LogicalId, members: readonly LogicalId[]): void {
    for (const id of this.membersOf.get(parentId) ?? []) {
      const parents = this.readers.get(id);
      parents?.delete(parentId);
      if (parents?.size === 0) this.readers.delete(id);
    }
    if (members.length === 0) {
      this.membersOf.delete(parentId);
      return;
    }
    this.membersOf.set(parentId, members);
    for (const id of members) {
      let parents = this.readers.get(id);
      if (!parents) this.readers.set(id, (parents = new Set()));
      parents.add(parentId);
    }
  }

  private lengthsKey(heads: readonly LogicalId[]): string {
    return heads.map((id) => this.textOf(id)?.length ?? -1).join(',');
  }

  private read(parentId: LogicalId): OrderEntry | null {
    const listing = this.listingOf(parentId);
    return (listing && this.built.get(listing)) || this.build(parentId, listing);
  }

  private build(parentId: LogicalId, listing: readonly LogicalId[] | undefined): OrderEntry | null {
    const children = childArrayOf(this.nodeOf(parentId)) as Y.Array<LogicalId> | null;
    if (!children || children.length < 2) return null;
    const heads: LogicalId[] = [];
    const groups: SiblingGroup[] = [];
    const missing: string[] = [];
    const ranks = splitSiblingRanks(
      children,
      this.textOf,
      heads,
      (id) => splitPointsOf(this.nodeOf(id)),
      groups,
      missing
    );
    const ids = listing ?? children.toArray();
    const order = splitSiblingOrder(ids, ranks);
    const shown = order ? order.map((index) => ids[index]!) : ids;
    const waiting = heads.filter(
      (id) => splitPointsOf(this.nodeOf(id)).length === 0 && copiesOf(id, this.textOf).length === 0
    );
    const entry = { ranks, shown, waiting, lengths: this.lengthsKey(waiting), groups, missing };
    if (groups.length > 0) this.grouped.add(parentId);
    else this.grouped.delete(parentId);
    if (listing) {
      this.built.set(listing, entry);
      this.noteMembers(parentId, heads);
    }
    if ((waiting.length > 0 || missing.length > 0) && listing) this.withRuns.add(parentId);
    else this.withRuns.delete(parentId);
    return entry;
  }
}

/**
 * Indexes of `ids` in the order the rule shows them, or null when nothing moves. Each run of
 * consecutive ids from one group is put in rank order; the list can be a parent's shared
 * children or a projection's working copy of them.
 */
export function splitSiblingOrder(ids: readonly LogicalId[], ranks: SiblingRanks): number[] | null {
  if (!ranks) return null;
  const order = ids.map((_, index) => index);
  // A child listed twice shows at its first listing: a later one stays where it is, out of
  // the groups, so it does not cut a group in two.
  const seen = new Set<LogicalId>();
  const firsts: number[] = [];
  ids.forEach((id, index) => {
    if (seen.has(id)) return;
    seen.add(id);
    firsts.push(index);
  });
  let moved = false;
  for (let start = 0; start < firsts.length;) {
    const first = ranks.get(ids[firsts[start]!]!);
    let end = start + 1;
    while (first && end < firsts.length && ranks.get(ids[firsts[end]!]!)?.group === first.group)
      end += 1;
    if (end - start > 1) {
      const segment = firsts.slice(start, end);
      segment.sort((left, right) => ranks.get(ids[left]!)!.rank - ranks.get(ids[right]!)!.rank);
      for (let at = 0; at < segment.length; at += 1) {
        const index = firsts[start + at]!;
        if (order[index] !== segment[at]) moved = true;
        order[index] = segment[at]!;
      }
    }
    start = end;
  }
  return moved ? order : null;
}
