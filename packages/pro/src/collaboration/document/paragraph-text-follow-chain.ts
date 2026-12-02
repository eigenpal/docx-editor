/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Following text whose anchor shows only as following text itself.
 *
 * A peer joins a paragraph (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22) into the one before it,
 * and an undo then takes that one out of the document: the joined characters show where the
 * undo joins its text (`undo-unlisted-text.ts`), as following text, and no paragraph shows a
 * copy of them. An undo that then puts back a character the joined paragraph lost puts it
 * into that deleted paragraph, after characters whose only shown copy is that following text.
 * It shows in the paragraph that shows them, inside their piece (`paragraph-text-placement.ts`).
 */
import type { LogicalId } from './identity.ts';
import type { Identity } from './paragraph-text-identity.ts';
import type { FollowingText } from './paragraph-text-follow.ts';
import { MAX_FOLLOW_NESTING } from './paragraph-text-placement.ts';

/** A piece that waits, and the characters it went in after, nearest first. */
export interface WaitingPiece {
  readonly following: FollowingText;
  readonly after: readonly Identity[];
}

/**
 * Place each waiting piece after the nearest character it went in after that another
 * source's piece shows, in the paragraph that shows that piece, read from `incoming` once
 * every other piece is placed. A piece placed this way can hold such a character for another
 * piece, so this repeats, at most {@link MAX_FOLLOW_NESTING} times. When two paragraphs show
 * one character, the one with the lower ID takes the piece, and of two sources the one with
 * the lower ID counts, on every replica. A piece none of whose characters shows is not
 * placed: it shows nowhere, as before.
 */
export function placeAfterFollowing<Entry extends WaitingPiece>(
  waiting: readonly Entry[],
  incoming: ReadonlyMap<LogicalId, readonly FollowingText[]>,
  place: (entry: Entry, following: FollowingText, target: LogicalId) => void
): void {
  if (waiting.length === 0) return;
  const shownIn = new Map<Identity, { readonly target: LogicalId; readonly source: LogicalId }>();
  const note = (target: LogicalId, piece: FollowingText): void => {
    for (const identity of piece.identities) {
      if (identity === null) continue;
      const shown = shownIn.get(identity);
      if (
        shown === undefined ||
        target < shown.target ||
        (target === shown.target && piece.source < shown.source)
      ) {
        shownIn.set(identity, { target, source: piece.source });
      }
    }
  };
  for (const [target, pieces] of incoming) for (const piece of pieces) note(target, piece);
  let left = waiting;
  for (let depth = 0; depth < MAX_FOLLOW_NESTING && left.length > 0; depth += 1) {
    const placed: { entry: Entry; following: FollowingText; target: LogicalId }[] = [];
    const next: Entry[] = [];
    for (const entry of left) {
      const { source } = entry.following;
      const after = entry.after.find((identity) => {
        const shown = shownIn.get(identity);
        return shown !== undefined && shown.source !== source;
      });
      if (after === undefined) next.push(entry);
      else {
        const following = { ...entry.following, after, before: false };
        placed.push({ entry, following, target: shownIn.get(after)!.target });
      }
    }
    if (placed.length === 0) return;
    for (const { entry, following, target } of placed) {
      place(entry, following, target);
      note(target, following);
    }
    left = next;
  }
}
