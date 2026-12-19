/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/** What `paragraph-text-follow.ts` reads from one text's identities. */
import { parseClientClock, type LogicalId } from './identity.ts';
import { identityRuns, type IdentityRun } from './paragraph-identity-index.ts';
import { isCopyAt, type Identity, type TextIdentities } from './paragraph-text-identity.ts';
import type { FollowingText, PlacedText } from './paragraph-text-follow.ts';

/** The identities of the copies one text holds: moved, or put back by an undo. */
export function copiesIn(identities: TextIdentities): Set<Identity> {
  const copies = new Set<Identity>();
  identities.ids.forEach((id, position) => {
    if (id !== null && isCopyAt(identities, position)) {
      copies.add(id);
    }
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
  hidden: ReadonlySet<number>
): readonly FollowingText[] {
  if (incoming.length === 0) return incoming;
  const seen = new Set<Identity>();
  identities.ids.forEach((id, position) => {
    if (id !== null && !hidden.has(position)) seen.add(id);
  });
  const distinct: FollowingText[] = [];
  for (const following of incoming) {
    const kept = following.positions.flatMap((_, at) => {
      const id = following.identities[at] ?? null;
      if (id !== null && seen.has(id)) return [];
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
 * before other text: it shows right after the character, as it did in the survivor, and the
 * survivor's own text after that character follows it there. Then by source, and by position
 * in the source.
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
