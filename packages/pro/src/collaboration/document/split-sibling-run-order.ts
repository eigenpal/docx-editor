/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * How one run of concurrent split siblings is ordered (`split-sibling-order.ts`).
 *
 * Each block of the run shows the copies and the split points of its first listed paragraph
 * (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22). Two blocks compare by the nearest split of one
 * paragraph that both name, by where its first moved character stands; without one, by where
 * the first copied character of each stands in the text it came from; and last by the
 * pairwise rule, which reads which block holds the start of the other. Every input is an item
 * ID, an order, or a mark that every replica holds alike.
 */
import * as Y from 'yjs';
import type { LogicalId } from './identity.ts';
import { firstItem, structAt } from './yjs-items.ts';
import { itemIdentity, type Identity } from './paragraph-text-identity.ts';
import { marksOfText } from './paragraph-text-marks.ts';
import { splitAtIn, type SplitPoint } from './split-points.ts';

/**
 * How many clocks of one paragraph's text the rule reads. It counts clocks, which every
 * replica holds alike whatever each one collected, so a long paragraph is cut at the same
 * place everywhere.
 */
const MAX_COPY_CLOCKS = 4096;

/**
 * The identities of the moved copies one paragraph's text holds, deleted or not, in text
 * order. A deleted character keeps its ID and its mark, so a later edit of the text does not
 * change what this returns.
 */
export function copiedIdentities(text: Y.Text): Identity[] {
  const marks = marksOfText(text);
  const copied: Identity[] = [];
  let clocks = 0;
  for (let item = firstItem(text); item && clocks < MAX_COPY_CLOCKS; item = item.right) {
    for (let offset = 0; offset < item.length && clocks < MAX_COPY_CLOCKS; offset += 1) {
      clocks += 1;
      // A formatting marker never carries a move mark, live or collected.
      if (!marks.origin('move', item.id.client, item.id.clock + offset)) continue;
      copied.push(itemIdentity(text, item, offset));
    }
  }
  return copied;
}

/** Whether `first` goes before `second`: `first` holds the start of `second`, after its own. */
function splitEarlier(first: readonly Identity[], second: readonly Identity[]): boolean {
  const start = second[0];
  if (start === undefined || first.length === 0) return false;
  return first.indexOf(start) > 0 && second.indexOf(first[0]!) <= 0;
}

/**
 * One concurrent split sibling and the items listed after it later, whose left origin is in
 * it: a paragraph split off it, or inserted after it, goes with it, so it shows right after
 * it wherever the rule puts it. Deleted items count, so a follower of a deleted paragraph
 * keeps that paragraph's place.
 */
export interface Block {
  readonly head: Y.Item;
  readonly items: Y.Item[];
}

/** The paragraph a listing item names first. */
export function headId(item: Y.Item): LogicalId {
  return (item.content.getContent() as unknown[])[0] as LogicalId;
}

export function copiesOf(id: LogicalId, textOf: (id: LogicalId) => Y.Text | null): Identity[] {
  const text = typeof id === 'string' ? textOf(id) : null;
  return text ? copiedIdentities(text) : [];
}

/** Where a character stands: its text, and its place among the text's clocks. */
interface SourcePlace {
  readonly text: Y.Text;
  readonly at: number;
}

/**
 * Where the character an identity names stands in the text that holds it, deleted or not.
 * Every copy of one character resolves to the identity of the character first typed, so the
 * pieces of one split paragraph, however often split again, compare in the order of the text
 * they came from.
 *
 * Null when that text, or a record above it, is deleted, whether or not this replica's Yjs
 * collected it: a replica with garbage collection off still holds the text, one with it on
 * holds only a collected struct, and both then fall back to the pairwise rule alike.
 */
function sourcePlace(
  doc: Y.Doc,
  identity: Identity | undefined,
  places: Map<Y.Text, Map<string, number>>
): SourcePlace | null {
  const match = identity ? /^(\d+):(\d+)$/.exec(identity) : null;
  if (!match) return null;
  const client = Number(match[1]);
  const clock = Number(match[2]);
  const item = structAt(doc, { client, clock });
  const text = item?.parent;
  if (!item || !(text instanceof Y.Text)) return null;
  for (
    let holder = text._item;
    holder;
    holder = holder.parent instanceof Y.AbstractType ? holder.parent._item : null
  )
    if (holder.deleted) return null;
  let starts = places.get(text);
  if (!starts) {
    starts = new Map();
    let at = 0;
    for (let next = firstItem(text); next; next = next.right) {
      starts.set(`${next.id.client}:${next.id.clock}`, at);
      at += next.length;
    }
    places.set(text, starts);
  }
  const start = starts.get(`${item.id.client}:${item.id.clock}`);
  return start === undefined ? null : { text, at: start + clock - item.id.clock };
}

/**
 * What one block shows first: the copies of its first paragraph that is still listed, when a
 * split listed it there. A deleted paragraph has no text to read, so a paragraph split off it
 * stands for it; a block moved after it has copies of its own, which tell nothing of a split.
 * A block whose first listed paragraph no split listed there shows no copies: a paragraph split
 * off that one tells where it goes after it, not where the block goes.
 */
function blockCopies(
  block: Block,
  textOf: (id: LogicalId) => Y.Text | null,
  keyed: (item: Y.Item) => boolean
): Identity[] {
  for (const item of block.items) {
    if (item.deleted) continue;
    if (!keyed(item)) return [];
    const copies = copiesOf(headId(item), textOf);
    if (copies.length > 0) return copies;
  }
  return [];
}

/**
 * Whether block `first` goes before block `second`. When both start with a copy of a
 * character of one text, the one whose character comes first does. Otherwise, the pairwise
 * rule: `first` holds the start of `second`, after its own.
 */
function blockBefore(
  first: readonly Identity[],
  second: readonly Identity[],
  firstPlace: SourcePlace | null,
  secondPlace: SourcePlace | null
): boolean {
  if (firstPlace && secondPlace && firstPlace.text === secondPlace.text)
    return firstPlace.at < secondPlace.at;
  return splitEarlier(first, second);
}

/**
 * The split points of one block: those of its first paragraph that is still listed and holds
 * any. A paragraph split off a deleted one keeps the deleted one's split point. A block whose
 * first listed paragraph no split listed there has none, as with its copies.
 */
function blockPoints(
  block: Block,
  pointsOf: (id: LogicalId) => readonly SplitPoint[],
  keyed: (item: Y.Item) => boolean
): readonly SplitPoint[] {
  for (const item of block.items) {
    if (item.deleted) continue;
    if (!keyed(item)) return [];
    const points = pointsOf(headId(item));
    if (points.length > 0) return points;
  }
  return [];
}

/**
 * Whether this replica holds the character an identity names, live, deleted, or collected.
 * One it does not hold yet can still arrive and stand in a live text.
 */
export function identityArrived(doc: Y.Doc, identity: string): boolean {
  const [client, clock] = identity.split(':').map(Number);
  return clock! < Y.getState(doc.store, client!);
}

/**
 * Whether the character `first` names comes before the one `second` names, or null when
 * this replica cannot tell alike with every other: both stand in one live text, or one author
 * typed or loaded both, whose clocks go up in text order within one insert. The clocks decide
 * only when this replica holds both characters and they do not stand in one live text, so
 * every replica that holds all updates reads the same answer, whatever their arrival order.
 * A character not received yet goes to `missing`, and the answer is null until it arrives.
 */
function identityBefore(
  doc: Y.Doc | null,
  first: string,
  second: string,
  places: Map<Y.Text, Map<string, number>>,
  missing: string[]
): boolean | null {
  if (first === second) return null;
  const keys = splitKeys(doc, [first, second], places, missing);
  return keys && keys[0] !== keys[1] ? keys[0]! < keys[1]! : null;
}

/**
 * Comparable places for split points (`client:clock`, or `client:clock+` for just after that
 * character), or null when this replica cannot place them alike with every other: all stand
 * in one live text, or one author typed or loaded all of them, whose clocks go up in text order
 * within one insert. The clocks decide only when this replica holds every character and they
 * do not all stand in one live text, so every replica that holds all updates reads the same
 * places, whatever their arrival order. A character not received yet goes to `missing`, and
 * the answer is null until it arrives.
 */
export function splitKeys(
  doc: Y.Doc | null,
  points: readonly string[],
  places: Map<Y.Text, Map<string, number>>,
  missing: string[],
  /** Whether one author's clocks may decide when the places are in different texts. */
  byClock = true
): number[] | null {
  if (!doc) return null;
  const parsed = points.map((point) => ({
    identity: point.endsWith('+') ? point.slice(0, -1) : point,
    after: point.endsWith('+') ? 0.5 : 0,
  }));
  const absent = parsed
    .map(({ identity }) => identity)
    .filter((identity) => !identityArrived(doc, identity));
  if (absent.length > 0) {
    missing.push(...absent);
    return null;
  }
  const placed = parsed.map(({ identity }) => sourcePlace(doc, identity, places));
  if (placed.every((place) => place && place.text === placed[0]!.text))
    return placed.map((place, at) => place!.at + parsed[at]!.after);
  if (!byClock) return null;
  const clocks = parsed.map(({ identity }) => identity.split(':').map(Number));
  if (clocks.every(([client]) => client === clocks[0]![0]))
    return clocks.map(([, clock], at) => clock! + parsed[at]!.after);
  return null;
}

/**
 * Whether block `first` goes before block `second` by the split points they recorded: the
 * nearest split of one paragraph both name decides, by where its first moved character stands.
 * Null when they name none in common, the same character, or characters this replica cannot
 * order, as a release without the field leaves them.
 */
function splitBefore(
  doc: Y.Doc | null,
  first: readonly SplitPoint[],
  second: readonly SplitPoint[],
  places: Map<Y.Text, Map<string, number>>,
  missing: string[]
): boolean | null {
  for (let at = first.length - 1; at >= 0; at -= 1) {
    const other = splitAtIn(second, first[at]!.source);
    if (other === null) continue;
    return identityBefore(doc, first[at]!.at, other, places, missing);
  }
  return null;
}

/** The blocks of one concurrent run in the order the rule shows them, or null when unchanged. */
export function orderOf(
  run: readonly Block[],
  textOf: (id: LogicalId) => Y.Text | null,
  doc: Y.Doc | null,
  pointsOf: (id: LogicalId) => readonly SplitPoint[],
  missing: string[],
  /** Whether an item's paragraph may stand for its block: a split listed it there. */
  keyed: (item: Y.Item) => boolean
): Block[] | null {
  const points = run.map((block) => blockPoints(block, pointsOf, keyed));
  const copies = run.map((block) => blockCopies(block, textOf, keyed));
  const places = new Map<Y.Text, Map<string, number>>();
  const starts = copies.map((list) => (doc ? sourcePlace(doc, list[0], places) : null));
  // Insertion sort by the rule, from the order Yjs gives: every replica starts from the same
  // order and reads the same copies, so every replica ends in the same order.
  const order = run.map((_, index) => index);
  let moved = false;
  for (let at = 1; at < order.length; at += 1) {
    for (let back = at; back > 0; back -= 1) {
      const later = order[back]!;
      const earlier = order[back - 1]!;
      // A block whose entries are all removed shows nothing, so nothing orders past it.
      if (run[earlier]!.items.every((item) => item.deleted)) {
        [order[back - 1], order[back]] = [later, earlier];
        continue;
      }
      const recorded = splitBefore(doc, points[later]!, points[earlier]!, places, missing);
      const before =
        recorded ?? blockBefore(copies[later]!, copies[earlier]!, starts[later]!, starts[earlier]!);
      if (!before) break;
      [order[back - 1], order[back]] = [later, earlier];
      moved = true;
    }
  }
  return moved ? order.map((index) => run[index]!) : null;
}
