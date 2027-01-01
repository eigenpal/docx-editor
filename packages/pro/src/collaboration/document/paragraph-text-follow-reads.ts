/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/** What `paragraph-text-follow.ts` reads from one text's identities. */
import type * as Y from 'yjs';
import { parseClientClock, type LogicalId } from './identity.ts';
import { identityRuns, type IdentityRun } from './paragraph-identity-index.ts';
import {
  isCopyAt,
  textIdentities,
  type Identity,
  type TextIdentities,
} from './paragraph-text-identity.ts';
import type { FollowAnchor } from './paragraph-text-moves.ts';
import type { CopyPlace } from './paragraph-text-following-copies.ts';
import type { FollowingText, PlacedText } from './paragraph-text-follow.ts';

/** The paragraphs whose identities stay cached after a read. */
const MAX_CACHED_IDENTITIES = 64;

/**
 * The identities of the texts read last. A source's stay: placing following text reads every
 * source again.
 */
export class CachedIdentities {
  private readonly cached = new Map<LogicalId, { text: Y.Text; identities: TextIdentities }>();
  /** The cached paragraphs that are not sources, read last at the end. */
  private readonly recent = new Set<LogicalId>();

  constructor(private readonly isSource: (paragraphId: LogicalId) => boolean) {}

  read(paragraphId: LogicalId, text: Y.Text): TextIdentities {
    let entry = this.cached.get(paragraphId);
    if (entry?.text !== text) {
      entry = { text, identities: textIdentities(text) };
      this.cached.set(paragraphId, entry);
    }
    this.touch(paragraphId);
    return entry.identities;
  }

  /** A paragraph was read, or became a source, or is one no longer. */
  touch(paragraphId: LogicalId): void {
    this.recent.delete(paragraphId);
    if (!this.cached.has(paragraphId) || this.isSource(paragraphId)) return;
    this.recent.add(paragraphId);
    if (this.recent.size <= MAX_CACHED_IDENTITIES) return;
    this.delete(this.recent.values().next().value!);
  }

  delete(paragraphId: LogicalId): void {
    this.cached.delete(paragraphId);
    this.recent.delete(paragraphId);
  }

  clear(): void {
    this.cached.clear();
    this.recent.clear();
  }
}

/**
 * Which sources placed their text by whether a paragraph is deleted. Most such paragraphs
 * hold a character the text names, and the index tells when one of those comes or goes. A
 * character that a participant deleted is not in the index, so its paragraph is noted here.
 */
export class DeletionReads {
  private readonly answers = new Map<LogicalId, { deleted: boolean; sources: Set<LogicalId> }>();
  /** The source that is placed now, which depends on each answer. */
  reader: LogicalId | null = null;

  constructor(private readonly isDeletedNow: (paragraphId: LogicalId) => boolean) {}

  readonly isDeleted = (paragraphId: LogicalId): boolean => {
    const deleted = this.isDeletedNow(paragraphId);
    if (this.reader === null || this.reader === paragraphId) return deleted;
    const answer = this.answers.get(paragraphId);
    if (answer) answer.sources.add(this.reader);
    else this.answers.set(paragraphId, { deleted, sources: new Set([this.reader]) });
    return deleted;
  };

  /** Take the sources that read another answer for a paragraph than it has now. */
  outdated(paragraphId: LogicalId, deleted: boolean): Iterable<LogicalId> {
    const answer = this.answers.get(paragraphId);
    if (!answer || answer.deleted === deleted) return [];
    this.answers.delete(paragraphId);
    return answer.sources;
  }

  clear(): void {
    this.answers.clear();
  }
}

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
  for (const anchors of identities.beyond.values())
    for (const anchor of anchors) add(anchor.identity);
  for (const copied of identities.copiedAfter) for (const identity of copied ?? []) add(identity);
  for (const identity of joinedAfter ?? []) add(identity);
  return runs;
}

/**
 * The following text a paragraph shows, without characters it already shows. Copies of one
 * character in two deleted paragraphs, or a copy and its original, can follow to one place;
 * the paragraph's own text comes first, then the copy that `FollowingCopies` chose
 * (`placeOf`), then the pieces in their one order on every replica. A character whose copy
 * shows as following text of another paragraph does not show here.
 * What a piece holds behind a character left out shows behind the copy that stays: two joins
 * (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22) can copy one text, with typing only in one copy.
 */
export function distinctIncoming(
  paragraph: LogicalId,
  incoming: readonly FollowingText[],
  identities: TextIdentities,
  hidden: ReadonlySet<number>,
  placeOf: (identity: Identity) => CopyPlace | null
): readonly FollowingText[] {
  if (incoming.length === 0) return incoming;
  const seen = new Set<Identity>();
  identities.ids.forEach((id, position) => {
    if (id !== null && !hidden.has(position)) seen.add(id);
  });
  const distinct: FollowingText[] = [];
  /** The last piece that names each character from behind. */
  let last: Map<string, number> | null = null;
  const waiting = new Map<number, FollowingText[]>();
  /** What someone typed inside a shown copy, by the character in front of it. */
  const typed = new Map<string, string>();
  incoming.forEach((following, index) => {
    const { positions, identities: own, items, source } = following;
    /** Where the run being read starts, and the characters of it that show here. */
    let start = 0;
    let kept: number[] = [];
    const add = (end: number): void => {
      const shown = kept;
      const from = start;
      start = end + 1;
      kept = [];
      if (shown.length === 0) return;
      if (shown.length === positions.length) {
        distinct.push(following);
        return;
      }
      const part = {
        positions: shown.map((at) => positions[at]!),
        identities: shown.map((at) => own[at] ?? null),
        items: shown.map((at) => items[at]!),
      };
      let after = own[from - 1];
      if (!after) {
        distinct.push({ ...following, ...part });
        return;
      }
      last ??= new Map(incoming.flatMap((one, at) => (one.before ? [] : [[one.after, at]])));
      // What someone typed right behind that character comes first.
      if (items[shown[0]!] !== own[shown[0]!])
        for (let next = typed.get(after); next; next = typed.get(next)) after = next;
      const at = Math.max(index, last.get(after) ?? index);
      const rest = waiting.get(at);
      const piece = { source, after, before: false, ...part };
      if (rest) rest.push(piece);
      else waiting.set(at, [piece]);
    };
    own.forEach((id, at) => {
      if (id === null) {
        kept.push(at);
        return;
      }
      if (seen.has(id)) {
        add(at);
        return;
      }
      const place = placeOf(id);
      if (place && (place.target !== paragraph || place.source !== following.source)) return;
      seen.add(id);
      kept.push(at);
      const front = at > 0 ? own[at - 1] : null;
      if (front && items[at] === id) typed.set(front, id);
    });
    add(positions.length);
    distinct.push(...(waiting.get(index) ?? []));
  });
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

/**
 * The anchors of `TextIdentities.beyond` for the item at `position`, when a split left the item
 * alone: the text behind it, which `isHere` looks up, does not show in this paragraph. Items
 * beside it that wait for a place in the same way do not count.
 */
export function anchorsBeyond(
  identities: TextIdentities,
  position: number,
  isHere: (identity: Identity) => boolean
): readonly FollowAnchor[] | null {
  const anchors = identities.beyond.get(position);
  if (!anchors) return null;
  let waits = true;
  for (let at = position; at < identities.ids.length; at += 1) {
    if (identities.starts[at]) waits = identities.beyond.has(at);
    if (waits || identities.deleted[at]) continue;
    const id = identities.ids[at] ?? null;
    return id === null || isHere(id) ? null : anchors;
  }
  return anchors;
}

/** Tells whether this text holds a copy of a character that a move, not an undo or redo, wrote. */
export function movedCopiesIn(identities: TextIdentities): (id: Identity) => boolean {
  let moved: Set<Identity> | null = null;
  return (id) => {
    if (!moved) {
      const found = new Set<Identity>();
      identities.ids.forEach((other, at) => {
        if (other && identities.moved[at] && !identities.restored[at]) found.add(other);
      });
      moved = found;
    }
    return moved.has(id);
  };
}

/** Hide each original whose copy shows as following text. */
export function hideCopied(
  identities: TextIdentities,
  hidden: Set<number>,
  following: { readonly size: number; has(id: Identity): boolean }
): void {
  if (following.size === 0) return;
  identities.ids.forEach((id, position) => {
    if (id !== null && !isCopyAt(identities, position) && following.has(id)) hidden.add(position);
  });
}
