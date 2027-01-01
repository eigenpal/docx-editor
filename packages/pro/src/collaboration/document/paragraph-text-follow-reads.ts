/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/** What `paragraph-text-follow.ts` reads from one text's identities. */
import type * as Y from 'yjs';
import { parseClientClock, type LogicalId } from './identity.ts';
import { identityRuns, type IdentityRun } from './paragraph-identity-index.ts';
import { isCopyAt, type Identity, type TextIdentities } from './paragraph-text-identity.ts';
import { marksOfText } from './paragraph-text-marks.ts';
import type { FollowingText, PlacedText } from './paragraph-text-follow.ts';

/** A move, a move put back by undo or redo, or a copy without a live move. */
type CopyKind = 'move' | 'reput' | 'other';

/**
 * Each copy in this w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) hides the original
 * w:t character (CT_Text, §17.3.3.31). Only a live move without a restore mark
 * takes priority over a restore in another paragraph, as in splitReputCopies.
 * Decide for the whole identity in this pass. The first copy holds the place
 * even when a later copy in this paragraph gives the move priority.
 */
export function copiesIn(identities: TextIdentities): ReadonlyMap<Identity, CopyKind> {
  const copies = new Map<Identity, CopyKind>();
  identities.ids.forEach((id, position) => {
    if (id === null || !isCopyAt(identities, position)) return;
    if (identities.moved[position] && !identities.deleted[position]) {
      if (!identities.reput[position]) copies.set(id, 'move');
      else if (copies.get(id) !== 'move') copies.set(id, 'reput');
    } else if (!copies.has(id)) copies.set(id, 'other');
  });
  return copies;
}

/**
 * The identities whose showing decides where a source's following text goes: its own
 * characters, which follow only while no copy of them shows, the characters it was typed
 * after or copied after, and the characters before an anchor a participant deleted.
 */
export function dependencyRuns(
  identities: TextIdentities,
  /** A join depends on its boundary and the characters behind it. */
  joinedAfter?: readonly Identity[]
): IdentityRun[] {
  const runs = identityRuns(identities).map((run) => ({ ...run, kind: 'original' as const }));
  const add = (identity: Identity): void => {
    const parsed = parseClientClock(identity);
    if (parsed)
      runs.push({
        client: parsed.client,
        start: parsed.clock,
        end: parsed.clock + 1,
        kind: 'original',
      });
  };
  for (const anchors of identities.anchors)
    for (const anchor of anchors ?? []) add(anchor.identity);
  for (const anchors of identities.behind) for (const anchor of anchors ?? []) add(anchor.identity);
  for (const copied of identities.copiedAfter) for (const identity of copied ?? []) add(identity);
  for (const identity of joinedAfter ?? []) add(identity);
  return runs;
}

/**
 * The following text a paragraph shows, without characters it already shows. Copies of one
 * character in two deleted paragraphs, or a copy and its original, can follow to one place;
 * the paragraph's own text comes first, then the pieces in their one order on every replica.
 */
export function distinctIncoming(
  incoming: readonly FollowingText[],
  identities: TextIdentities,
  hidden: ReadonlySet<number>,
  text: Y.Text
): readonly FollowingText[] {
  if (incoming.length === 0) return incoming;
  const seen = new Set<Identity>();
  identities.ids.forEach((id, position) => {
    if (id !== null && !hidden.has(position)) seen.add(id);
  });
  // A character hides behind a copy that a move wrote, wherever the two follow to. The copy
  // stands beside the text it was moved with, and the original only behind the join. An undo or
  // redo can write either of them again, so the item alone does not tell which one it is.
  const marks = marksOfText(text);
  const isMoved = (item: string): boolean => {
    const at = parseClientClock(item);
    return !!at && marks.origin('move', at.client, at.clock) !== null;
  };
  // The sources that hold a moved copy of each character.
  const copied = new Map<Identity, Set<LogicalId>>();
  for (const { source, identities: ids, items } of incoming)
    ids.forEach((id, at) => {
      if (id === null || id === items[at] || !isMoved(items[at]!)) return;
      const sources = copied.get(id);
      if (sources) sources.add(source);
      else copied.set(id, new Set([source]));
    });
  // A move that took a source's own text took the copies beside it too, so they hide as well.
  const takers = new Map<LogicalId, Set<LogicalId>>();
  if (copied.size > 0)
    for (const { source, identities: ids, items } of incoming)
      ids.forEach((id, at) => {
        const sources = id === null ? undefined : copied.get(id);
        if (!sources || isMoved(items[at]!)) return;
        const taken = takers.get(source) ?? new Set();
        for (const taker of sources) if (taker !== source) taken.add(taker);
        takers.set(source, taken);
      });
  const takenOn = (id: Identity, source: LogicalId, item: string): boolean => {
    const sources = copied.get(id);
    if (!sources) return false;
    if (!isMoved(item)) return true;
    const by = takers.get(source);
    return !!by && [...by].some((taker) => sources.has(taker));
  };
  // Crossed moves can each take the other's text. A character shows even where all were taken.
  const left = new Set<Identity>();
  if (copied.size > 0)
    for (const { source, identities: ids, items } of incoming)
      ids.forEach((id, at) => {
        if (id !== null && copied.has(id) && !takenOn(id, source, items[at]!)) left.add(id);
      });
  const distinct: FollowingText[] = [];
  for (const following of incoming) {
    const { source, items } = following;
    const kept = following.positions.flatMap((_, at) => {
      const id = following.identities[at] ?? null;
      if (id !== null && seen.has(id)) return [];
      if (id !== null && left.has(id) && takenOn(id, source, items[at]!)) return [];
      if (id !== null) seen.add(id);
      return [at];
    });
    if (kept.length === following.positions.length) distinct.push(following);
    else if (kept.length > 0) {
      distinct.push({
        ...following,
        positions: kept.map((at) => following.positions[at]!),
        identities: kept.map((at) => following.identities[at] ?? null),
        items: kept.map((at) => following.items[at]!),
      });
    }
  }
  return distinct;
}

/**
 * Where placed text is in its paragraph now, index for index with its characters, without
 * those the text no longer holds. A write earlier in the same transaction can move them, and
 * a copy it wrote can carry the same identity as the character it copies, so each character
 * is found by its Yjs item ID, never by its position or identity.
 */
export function positionsNow(placed: PlacedText, current: Pick<TextIdentities, 'items'>): number[] {
  const unchanged = placed.positions.every(
    (position, at) => current.items[position] === placed.items[at]
  );
  if (unchanged) return [...placed.positions];
  const at = new Map<string, number>();
  current.items.forEach((item, position) => at.set(item, position));
  return placed.items.flatMap((item) => {
    const position = at.get(item);
    return position === undefined ? [] : [position];
  });
}

const LAST = Number.MAX_SAFE_INTEGER;
const NO_JOIN = [LAST, LAST, LAST] as const;

/**
 * The order text from several sources shows in where it follows one character, the same on
 * every replica, whatever order it relocated the sources in. Text that joins sent on shows in
 * the order of the joins (`FollowingText.joinRank`: sequence, then `bySurvivorEdge` order),
 * before unranked pieces. The view then puts a word's continuation before a competing join.
 * Break ties by source and position in that source.
 */
export function byIncomingOrder(left: FollowingText, right: FollowingText): number {
  return (
    compareJoinRanks(left.joinRank ?? NO_JOIN, right.joinRank ?? NO_JOIN) ||
    (left.source < right.source ? -1 : left.source > right.source ? 1 : 0) ||
    left.positions[0]! - right.positions[0]!
  );
}

export function compareJoinRanks(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i]! - b[i]!;
  }
  return a.length - b.length;
}

/**
 * A join follows the nearest visible character at its boundary. The original paragraph
 * can still exist after the character disappears. Only a live holder fixes the position.
 * If no character survives there, text from the join precedes any later appended text.
 */
export function joinTarget(
  anchors: readonly Identity[] | undefined,
  follow: {
    shownCopy(identity: Identity): LogicalId | null;
    holdersOf(identity: Identity): readonly LogicalId[];
  },
  originalParagraph: (identity: Identity) => LogicalId | null,
  isDeleted: (paragraphId: LogicalId) => boolean
): { identity: Identity; target: LogicalId; atStart?: true } | null {
  if (!anchors?.length) return null;
  for (const identity of anchors) {
    // The index excludes deleted characters and tombstoned paragraphs. After checking
    // the displayed copy, only the one original can remain.
    const target = follow.shownCopy(identity) ?? follow.holdersOf(identity)[0];
    if (target !== undefined) return { identity, target };
  }
  const identity = anchors[0]!;
  const original = originalParagraph(identity);
  return original !== null && !isDeleted(original)
    ? { identity, target: original, atStart: true }
    : null;
}
