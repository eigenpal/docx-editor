/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// What a read of shared text that follows other text returns (`paragraph-text-follow.ts`).
import type { LogicalId } from './identity.ts';
import type { Identity, TextIdentities } from './paragraph-text-identity.ts';

/**
 * Characters of one paragraph's text, as the index last read them: their positions, and the
 * identities at those positions. A writer that changes the text earlier in its transaction,
 * as a join that first deletes what a removed paragraph's copies hid, moves the positions,
 * not the identities.
 */
export interface PlacedText {
  readonly positions: readonly number[];
  readonly identities: readonly (Identity | null)[];
  /** The Yjs item ID of each character (`TextIdentities.items`), which finds it again. */
  readonly items: readonly string[];
}

/**
 * Text of a deleted paragraph that follows a move: its positions, shown after the character
 * `after`, or before it when `before` is set.
 */
export interface FollowingText extends PlacedText {
  /** This suffix of the same paragraph must move out of its old position on adoption. */
  readonly displaced?: true;
  readonly source: LogicalId;
  readonly after: Identity;
  readonly before: boolean;
  /** How many nodes, as tabs, stand between `after` and the text. It shows beyond them too. */
  readonly past?: number;
  /** Where it shows, when not where a copy of `after` shows: its original's paragraph. */
  readonly target?: LogicalId;
  /** An undo or a join into an empty paragraph places it at the start of `target`. */
  readonly atStart?: true;
  /** The join that sent it to `target` (`TextJoinTarget.joinRank`): it orders text from joins. */
  readonly joinRank?: readonly number[];
  /** It has no place of its own, and goes with the text in front of it. */
  readonly besideOnly?: true;
}

/**
 * A run a source's read found (`TextFollow.followingOf`), with the characters it was typed
 * after when none of them has a shown copy: it waits for one of them to show as another
 * source's following text.
 */
export interface FoundFollowing extends FollowingText {
  readonly chain?: readonly Identity[];
  /** It stands right behind the run before it (`WaitingPiece.adjoins`). */
  readonly adjoins?: true;
}

/** A found run while the read still adds characters to it. */
export interface OpenFollowing extends FoundFollowing {
  readonly positions: number[];
  readonly identities: (Identity | null)[];
  readonly items: string[];
}

/** What one paragraph shows of its own text, and what it shows of others'. */
export interface ShownText {
  readonly identities: TextIdentities;
  /** Positions of the paragraph's own text that do not show here. */
  readonly hidden: ReadonlySet<number>;
  /** Text from deleted paragraphs that shows in this one. */
  readonly incoming: readonly FollowingText[];
  /** How many nodes were deleted right behind the item at a position, or right before it. */
  readonly deletedNodes?: (position: number, before: boolean) => number;
}
