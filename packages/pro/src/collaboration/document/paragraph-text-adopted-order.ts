/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Keep the identities of text that an adoption shows in another order.
 *
 * An edit first writes the text that follows into its paragraph (`w:p`, CT_P, ECMA-376 Part 1
 * §17.3.1.22) as copies, and then writes the difference between the paragraph and what the
 * editor holds. Several concurrent joins can leave the copies in another order than the editor
 * showed. By value alone, the difference would then delete text and type it again as new text,
 * and two participants who type at the same time would each type it. Every character the editor
 * showed has an identity, so the edit moves those characters instead.
 */
import type * as Y from 'yjs';
import { asLogicalId, isNextClock, type LogicalId } from './identity.ts';
import type { FollowingText, ShownText } from './paragraph-text-follow.ts';
import { placeFollowingText, type FollowingSlot } from './paragraph-text-placement.ts';
import type { Step, Token } from './paragraph-text-diff.ts';
import { textIdentities } from './paragraph-text-identity.ts';
import { textMarksOf } from './paragraph-text-marks.ts';
import { ORIGIN_KEY } from './paragraph-text-moves.ts';
import { attributeSignature } from './paragraph-text.ts';
import { embedItemAt } from './yjs-items.ts';

/** The identities of the characters a paragraph shows, in the order it shows them. */
export function shownOrder(shown: ShownText): readonly string[] {
  const order: string[] = [];
  const { atStart, atPosition, atEnd, inside } = placeFollowingText(shown);
  const show = (pieces: readonly FollowingText[]): void => {
    for (const piece of pieces) {
      const slots = inside.get(piece);
      piece.identities.forEach((identity, index) => showAt(identity, slots?.get(index)));
    }
  };
  // The placement nests pieces only as deep as its limit and never in a cycle.
  const showAt = (identity: string | null, slot: FollowingSlot | undefined): void => {
    if (slot) show(slot.before);
    if (identity) order.push(identity);
    if (slot) show(slot.after);
  };
  show(atStart);
  shown.identities.ids.forEach((identity, position) => {
    if (!shown.hidden.has(position)) showAt(identity, atPosition.get(position));
  });
  show(atEnd);
  return order;
}

/**
 * The character that a piece placed beside the item at `at` stands beside here, on the same
 * side. A picture (or a tab or break) that went with its deleted paragraph shows nothing, so the
 * piece stands beside the nearest character on its other side, as it does beside deleted letters.
 */
export function shownBeside(
  piece: FollowingText,
  at: number,
  text: Y.Text,
  { identities, hidden }: ShownText,
  isGone: (node: LogicalId) => boolean
): string {
  const node = (embedItemAt(text, at)?.content as { embed?: { n?: unknown } } | undefined)?.embed
    ?.n;
  if (typeof node !== 'string' || !isGone(asLogicalId(node))) return piece.after;
  const { ids } = identities;
  const step = piece.before ? 1 : -1;
  for (let index = at + step; index >= 0 && index < ids.length; index += step) {
    const id = ids[index];
    if (id && !hidden.has(index)) return id;
  }
  return piece.after;
}

/** One write that keeps the shown order, in indexes into its tokens. */
export interface KeptOrder {
  readonly steps: readonly Step[];
  /** The new tokens: each character that stands elsewhere names the one it copies. */
  readonly after: Token[];
  /** The identities of those characters. */
  readonly copied: readonly string[];
  /** The old tokens those characters leave. */
  readonly left: readonly number[];
}

const isCharacter = (token: Token | undefined): boolean => typeof token?.insert === 'string';
const isHalf = (token: Token | undefined, first: number): boolean =>
  typeof token?.insert === 'string' && (token.insert.charCodeAt(0) & 0xfc00) === first;

/**
 * The write from `before`, what the paragraph shows after an adoption, to `after`, what the
 * editor holds, when the editor showed the characters in the order `order`. `stored` is the
 * whole text, hidden characters too. Null when both orders agree: the usual script is right.
 */
export function keepShownOrder(
  order: readonly string[],
  before: readonly Token[],
  stored: readonly Token[],
  identities: readonly (string | null)[],
  after: readonly Token[]
): KeptOrder | null {
  const indexOf = new Map(before.map((token, index) => [token.position!, index]));
  /** Each identity's character, and its index in `before`, or undefined where it is hidden. */
  const placeOf = new Map<string, { readonly value: unknown; readonly index?: number }>();
  for (const token of stored) {
    const identity = isCharacter(token) ? identities[token.position!] : null;
    if (!identity) continue;
    const index = indexOf.get(token.position!);
    if (index !== undefined || !placeOf.has(identity))
      placeOf.set(identity, { value: token.insert, index });
  }
  const old = order.map((identity) => placeOf.get(identity));
  let last = -1;
  const agrees = old.every((place) => {
    if (!place) return true;
    const follows = place.index !== undefined && place.index > last;
    last = place.index ?? last;
    return follows;
  });
  if (agrees) return null;

  // An edit at one place leaves what the editor showed on each side of it.
  const characters = after.flatMap((token, index) => (isCharacter(token) ? [index] : []));
  const same = (from: number, to: number): boolean =>
    old[from]?.value === after[characters[to]!]!.insert;
  const shorter = Math.min(old.length, characters.length);
  let head = 0;
  while (head < shorter && same(head, head)) head += 1;
  // Never keep one half of a surrogate pair.
  if (isHalf(after[characters[head - 1]!], 0xd800)) head -= 1;
  const shift = characters.length - old.length;
  let tail = 0;
  while (tail < shorter - head && same(old.length - 1 - tail, characters.length - 1 - tail))
    tail += 1;
  if (isHalf(after[characters[characters.length - tail]!], 0xdc00)) tail -= 1;

  /** Each new token the editor showed before: its character, and its old token if one shows. */
  const kept: { before?: number; after: number; identity?: string }[] = [];
  const keep = (at: number, to: number): void => {
    kept.push({ before: old[at]!.index, after: characters[to]!, identity: order[at]! });
  };
  for (let at = 0; at < head; at += 1) keep(at, at);
  for (let at = old.length - tail; at < old.length; at += 1) keep(at, at + shift);
  const nodeAt = new Map<string, number>();
  before.forEach((token, index) => {
    if (!isCharacter(token)) nodeAt.set(token.key, index);
  });
  after.forEach((token, index) => {
    const node = isCharacter(token) ? undefined : nodeAt.get(token.key);
    if (node === undefined) return;
    nodeAt.delete(token.key);
    kept.push({ before: node, after: index });
  });
  kept.sort((left, right) => left.after - right.after);

  const showing = kept.filter((pair) => pair.before !== undefined);
  const stays = new Set(
    longestIncreasing(showing.map((pair) => pair.before!)).map((index) => showing[index]!)
  );
  const steps: Step[] = [];
  let from = 0;
  let to = 0;
  const changeUpTo = (oldEnd: number, newEnd: number): void => {
    for (; from < oldEnd; from += 1) steps.push({ op: 'del', before: from });
    for (; to < newEnd; to += 1) steps.push({ op: 'ins', after: to });
  };
  for (const pair of stays) {
    changeUpTo(pair.before!, pair.after);
    steps.push({ op: 'eq', before: pair.before!, after: pair.after });
    from += 1;
    to += 1;
  }
  changeUpTo(before.length, after.length);

  const tokens = [...after];
  const copied: string[] = [];
  const left: number[] = [];
  let origin = '';
  let previous: { readonly at: number; readonly identity: string } | null = null;
  for (const pair of kept) {
    const { identity } = pair;
    if (identity === undefined || stays.has(pair)) continue;
    const token = after[pair.after]!;
    // A copy's characters take their identities from their offsets in its one insert.
    const continues =
      previous?.at === pair.after - 1 &&
      isNextClock(previous.identity, identity) &&
      attributeSignature(after[previous.at]!.attributes) === attributeSignature(token.attributes);
    if (!continues) origin = identity;
    tokens[pair.after] = { ...token, attributes: { ...token.attributes, [ORIGIN_KEY]: origin } };
    copied.push(identity);
    if (pair.before !== undefined) left.push(pair.before);
    previous = { at: pair.after, identity };
  }
  return { steps, after: tokens, copied, left };
}

/**
 * Mark each of the `copied` characters that stands in front of typing in `text`, as an undo
 * marks its copies (`^`). Text joined at the start of the paragraph names what it follows, so
 * a reader takes an unmarked copy there as joined text and shows it behind the typing.
 */
export function markInFront(text: Y.Text, copied: ReadonlySet<string>): void {
  if (copied.size === 0) return;
  const { ids, items, moved, deleted, starts } = textIdentities(text);
  /** The nearest shown character on the right, when a copy in front of it stays there. */
  let front: string | null = null;
  let length = 0;
  for (let at = ids.length - 1; at >= 0; at -= 1) {
    if (deleted[at]) continue;
    const id = ids[at] ?? null;
    if (!moved[at]) front = id;
    else if (!id || !copied.has(id)) front = null;
    else {
      length += 1;
      if (!starts[at] && !deleted[at - 1]) continue;
      const [client, clock] = items[at]!.split(':').map(Number);
      if (front) textMarksOf(text.doc!).markFollow(client!, clock!, length, `^${front}`);
      if (front) front = id;
    }
    length = 0;
  }
}

/** The indexes of a longest strictly increasing subsequence, in order. */
function longestIncreasing(values: readonly number[]): readonly number[] {
  /** The index of the smallest value that ends a subsequence of each length. */
  const ends: number[] = [];
  const previous: number[] = [];
  values.forEach((value, index) => {
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (values[ends[middle]!]! < value) low = middle + 1;
      else high = middle;
    }
    previous[index] = low > 0 ? ends[low - 1]! : -1;
    ends[low] = index;
  });
  const found: number[] = [];
  for (let at = ends[ends.length - 1] ?? -1; at >= 0; at = previous[at]!) found.push(at);
  return found.reverse();
}
