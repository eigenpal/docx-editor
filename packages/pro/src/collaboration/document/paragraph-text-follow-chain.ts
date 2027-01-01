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
 *
 * A live paragraph waits the same way. A peer types after the joined text, and an undo of the
 * join shows that typing as following text of the paragraph the join took it into. A later
 * deletion across paragraphs moves the typing on, and a collaborator types after its copy.
 * An undo of the deletion deletes the copy, so the second typing has no shown copy to follow:
 * it follows the first typing where that shows as following text (`chainAnchorsOf`).
 */
import type { DeletedCopyPlace } from './paragraph-text-deleted-copies.ts';
import type { LogicalId } from './identity.ts';
import type { Identity } from './paragraph-text-identity.ts';
import type { FollowAnchor } from './paragraph-text-moves.ts';
import type { FollowingText } from './paragraph-text-follow.ts';
import { MAX_FOLLOW_NESTING } from './paragraph-text-placement.ts';

/** A piece that waits, and the characters it went in after, nearest first. */
export interface WaitingPiece {
  readonly following: FollowingText;
  readonly after: readonly Identity[];
  /**
   * The piece can follow its own source's following text too: text a live paragraph passes
   * on goes elsewhere, and text typed after it goes along, also when Yjs put it in front.
   */
  readonly ownSource?: true;
  /** Whether the piece stood before the character in `after` at an index, and not after it. */
  readonly before?: (at: number) => boolean;
  /** Where a recorded join puts the piece while no other piece shows what it went in after. */
  readonly otherwise?: { readonly following: FollowingText; readonly target: LogicalId };
  /**
   * Where the piece of its source that this one stands right behind ends, when there is one:
   * it goes with that one at the latest. An item that shows nowhere can stand between the two.
   */
  readonly adjoins?: number;
}

/**
 * Place each waiting piece after the nearest character it went in after that another
 * source's piece shows, in the paragraph that shows that piece, read from `incoming` once
 * every other piece is placed, by another source's piece unless the waiting piece takes its
 * own source's (`ownSource`) or stood in front of the character. A piece placed this way can
 * hold such a character for another piece, so this repeats, at most {@link MAX_FOLLOW_NESTING}
 * times. When two paragraphs can show one character, the one that shows its copy takes the
 * piece, or else the one with the lower ID, and
 * of two sources the one with the lower ID counts, on every replica. A piece none of whose
 * characters shows goes where its join put it (`otherwise`), or with the one it stands behind
 * (`adjoins`). Any other one of a deleted source goes where the characters beside it were
 * deleted (`lastPlace`), or shows nowhere. A live source's stays in its paragraph.
 */
export function placeAfterFollowing<Entry extends WaitingPiece>(
  waiting: readonly Entry[],
  incoming: ReadonlyMap<LogicalId, readonly FollowingText[]>,
  reads: {
    /** The paragraph that shows a character's copy as following text (`FollowingCopies`). */
    readonly copyTarget: (identity: Identity) => LogicalId | null;
    /** The identities a piece shows that no paragraph holds in its own text. */
    readonly identitiesOf: (piece: FollowingText) => readonly (Identity | null)[];
    /** The paragraph that shows a copy of the character, or null. */
    readonly shownCopy: (identity: Identity) => LogicalId | null;
  },
  place: (entry: Entry, following: FollowingText, target: LogicalId) => void,
  /** Where a piece goes that no shown character leads to (`DeletedCopies`). */
  lastPlace: (entry: Entry) => DeletedCopyPlace | undefined
): void {
  if (waiting.length === 0) return;
  const shownIn = new Map<Identity, { readonly target: LogicalId; readonly source: LogicalId }>();
  const note = (target: LogicalId, piece: FollowingText): void => {
    for (const identity of reads.identitiesOf(piece)) {
      if (identity === null) continue;
      const shown = shownIn.get(identity);
      const copyTarget = reads.copyTarget(identity);
      const shows = copyTarget ?? target;
      if (target !== shows) continue;
      if (
        shown === undefined ||
        (copyTarget !== null && shown.target !== shows) ||
        target < shown.target ||
        (target === shown.target && piece.source < shown.source)
      ) {
        shownIn.set(identity, { target, source: piece.source });
      }
    }
  };
  for (const [target, pieces] of incoming) for (const piece of pieces) note(target, piece);
  const isHomeless = (id: Identity | null): boolean =>
    id !== null && !shownIn.has(id) && reads.shownCopy(id) === null;
  const placeChains = (pieces: readonly Entry[]): readonly Entry[] => {
    let left = pieces;
    for (let depth = 0; depth < MAX_FOLLOW_NESTING && left.length > 0; depth += 1) {
      const placed: { entry: Entry; following: FollowingText; target: LogicalId }[] = [];
      const next: Entry[] = [];
      for (const entry of left) {
        const { source, identities } = entry.following;
        const at = entry.after.findIndex((identity, index) => {
          const shown = shownIn.get(identity);
          if (shown === undefined) return false;
          // Another copy of the piece itself says nothing of where a join put it, or of the text
          // around it. A piece that also holds text without another place goes where that copy is.
          const own = identities.includes(identity);
          if (own && (entry.otherwise || !identities.some(isHomeless))) return false;
          return entry.ownSource === true || shown.source !== source || !!entry.before?.(index);
        });
        const after = entry.after[at];
        if (after === undefined) next.push(entry);
        else {
          const { joinRank: _rank, atStart: _start, target: _target, ...piece } = entry.following;
          const following = { ...piece, after, before: entry.before?.(at) ?? false };
          placed.push({ entry, following, target: shownIn.get(after)!.target });
        }
      }
      left = next;
      if (placed.length === 0) {
        // Each goes where its join put it, and can show what another piece went in after.
        for (const entry of next) if (entry.otherwise) placed.push({ entry, ...entry.otherwise });
        if (placed.length === 0) break;
        left = next.filter((entry) => !entry.otherwise);
      }
      for (const { entry, following, target } of placed) place(entry, following, target);
      for (const { following, target } of placed) note(target, following);
    }
    // Too deep a nesting must not hide text that its join gave a place.
    return left.filter((entry) => {
      if (!entry.otherwise) return true;
      const { following, target } = entry.otherwise;
      place(entry, following, target);
      note(target, following);
      return false;
    });
  };
  // A piece that goes with the one it stands behind can hold a character another piece follows.
  const placeBeside = (pieces: readonly Entry[]): readonly Entry[] =>
    placeBehindNeighbor(pieces, incoming, (entry, following, target) => {
      place(entry, following, target);
      note(target, following);
    });
  const settle = (pieces: readonly Entry[]): readonly Entry[] => {
    let left = placeChains(pieces);
    for (let depth = 0; depth < MAX_FOLLOW_NESTING && left.length > 0; depth += 1) {
      const rest = placeBeside(left);
      // Only text placed here lets a chain go on: one that stopped at the limit stays there.
      if (rest.length === left.length) break;
      left = placeChains(rest);
    }
    return left;
  };
  const placeLast = (pieces: readonly Entry[]): readonly Entry[] =>
    pieces.filter((entry) => {
      const last = entry.ownSource ? undefined : lastPlace(entry);
      if (!last) return true;
      const { identity, ...at } = last;
      const following = { ...entry.following, ...at, after: identity };
      place(entry, following, last.target);
      note(last.target, following);
      return false;
    });
  let left = settle(waiting);
  if (left.length === 0) return;
  // Text right behind another piece goes with that one, wherever that one goes.
  const adjoining = left.filter((entry) => entry.adjoins);
  const first = left.filter((entry) => !entry.adjoins);
  const still = placeLast(first);
  left = [...still, ...adjoining];
  // A chain that stopped at the nesting limit does not go on here.
  placeLast(still.length < first.length ? settle(left) : placeBeside(left));
}

/**
 * Place each piece that `adjoins` with the piece of its source that it stands right behind, and
 * return the pieces that are left.
 * Text typed where a picture (w:drawing, CT_Drawing, §17.3.3.9) stood names only the picture,
 * which shows as no character once it moved on.
 */
function placeBehindNeighbor<Entry extends WaitingPiece>(
  left: readonly Entry[],
  incoming: ReadonlyMap<LogicalId, readonly FollowingText[]>,
  place: (entry: Entry, following: FollowingText, target: LogicalId) => void
): readonly Entry[] {
  const adjoining = left.filter((entry) => entry.adjoins !== undefined);
  if (adjoining.length === 0) return left;
  const sources = new Set(adjoining.map((entry) => entry.following.source));
  const endsAt = new Map<string, { readonly piece: FollowingText; readonly target: LogicalId }>();
  const note = (piece: FollowingText, target: LogicalId): void => {
    if (sources.has(piece.source))
      endsAt.set(`${piece.source} ${piece.positions.at(-1)!}`, { piece, target });
  };
  for (const [target, pieces] of incoming) for (const piece of pieces) note(piece, target);
  const placed = new Set<Entry>();
  for (const entry of adjoining) {
    const { source, positions, identities, items } = entry.following;
    const neighbor = endsAt.get(`${source} ${entry.adjoins!}`);
    if (!neighbor) continue;
    const following = { ...neighbor.piece, positions, identities, items };
    place(entry, following, neighbor.target);
    note(following, neighbor.target);
    placed.add(entry);
  }
  return left.filter((entry) => !placed.has(entry));
}

/** What {@link chainAnchorsOf} reads of where characters show. */
export interface ChainReads {
  /** The paragraph that shows a copy of the character, or null. */
  shownCopy(identity: Identity): LogicalId | null;
  /** The paragraph that shows a copy a move wrote of the character, or null. */
  shownMovedCopy(identity: Identity): LogicalId | null;
  /** The live paragraphs that hold the character. */
  holdersOf(identity: Identity): readonly LogicalId[];
  /** The paragraph whose text holds the character's item, deleted or not. */
  originalParagraph(identity: Identity): LogicalId | null;
  isDeleted(paragraph: LogicalId): boolean;
  /** Whether the paragraph's text can follow a move (`TextFollow` sources). */
  isSource(paragraph: LogicalId): boolean;
}

/**
 * The characters text in the live paragraph `source` was typed after, nearest first, when no
 * anchor leads to a shown copy elsewhere: the run can follow one of them that shows only as
 * following text, its own source's or another's. An undo puts back a paragraph a deletion
 * across paragraphs removed, and the characters the deletion moved out of it show again as
 * the following text that they were before; text a peer typed after their moved copies goes
 * with them. A copy an undo wrote in `source` can show elsewhere as following text too. A copy
 * a move wrote in `source` keeps the text there, and text typed before a character never
 * waits. Undefined when the run does not wait.
 */
export function chainAnchorsOf(
  source: LogicalId,
  anchors: readonly FollowAnchor[] | null | undefined,
  reads: ChainReads
): readonly Identity[] | undefined {
  if (!anchors || anchors.length === 0) return undefined;
  const after: Identity[] = [];
  let followable = false;
  for (const anchor of anchors) {
    const shown = reads.shownCopy(anchor.identity);
    if (shown !== null && (shown !== source || reads.shownMovedCopy(anchor.identity) === source))
      return undefined;
    if (anchor.before) continue;
    after.push(anchor.identity);
    followable ||= mayFollow(anchor.identity, reads);
  }
  // Most such anchors are characters a participant deleted before typing: nothing shows them,
  // and the text stays without reading other sources on every placement.
  return followable ? after : undefined;
}

/**
 * Whether the character `identity` can show as following text: a source holds it, live, or
 * the deleted source that holds its item does.
 */
function mayFollow(identity: Identity, reads: ChainReads): boolean {
  if (reads.holdersOf(identity).some((holder) => reads.isSource(holder))) return true;
  const original = reads.originalParagraph(identity);
  return original !== null && reads.isDeleted(original) && reads.isSource(original);
}
