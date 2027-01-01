/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Where text that follows a move shows in a paragraph.
 *
 * The view shows following text by this placement, and an adoption writes it by the same
 * placement, so a write reads the paragraph in the order the editor showed it. When the two
 * placed a piece differently, a write read the paragraph reordered: it typed the piece again
 * without its identity and recorded the original as deleted.
 *
 * A piece shows after (or, with `before`, before) the first shown character of the paragraph
 * that has its anchor's identity. When no shown character has it, the piece shows at the
 * first character of another piece that has it, so text typed inside moved text stays inside
 * it, after the characters of that piece inserted after the anchor: a later insert after one
 * character shows before what followed that character, as it did to its typist. A piece whose
 * anchor shows nowhere here shows at the end, and a piece an undo joins in at the start shows
 * before everything else. An anchor can also name a node a move wrote here again.
 */
import { isNextClock } from './identity.ts';
import type { TextIdentities } from './paragraph-text-identity.ts';
import type { NodeSides } from './paragraph-text-moved-nodes.ts';
import type { FollowingText, ShownText } from './paragraph-text-follow.ts';

/** How deep pieces nest inside other pieces. A deeper piece shows at the end. */
export const MAX_FOLLOW_NESTING = 8;

/** The pieces that show before and after one character, in the order they show. */
export interface FollowingSlot {
  readonly before: readonly FollowingText[];
  readonly after: readonly FollowingText[];
}

export interface FollowingPlacement {
  /** Pieces at a shown character of the paragraph's own text, by its position. */
  readonly atPosition: ReadonlyMap<number, FollowingSlot>;
  /** Pieces at a character of another piece: by that piece, then by the character's index. */
  readonly inside: ReadonlyMap<FollowingText, ReadonlyMap<number, FollowingSlot>>;
  /** Pieces whose anchor shows nowhere here, in the order they show at the end. */
  readonly atEnd: readonly FollowingText[];
  /** Pieces an undo joins in at the start, in the order they show there. */
  readonly atStart: readonly FollowingText[];
}

interface MutableSlot {
  readonly before: FollowingText[];
  readonly after: FollowingText[];
}

interface PiecePosition {
  readonly piece: FollowingText;
  readonly index: number;
}

/** Where each piece of `shown.incoming` shows. */
export function placeFollowingText(shown: ShownText): FollowingPlacement {
  const { firstShown, firstInPiece } = findAnchors(shown);
  const parentOf = new Map<FollowingText, PiecePosition>();
  for (const piece of shown.incoming) {
    const host = firstInPiece.get(piece.after);
    if (host && host.piece !== piece) parentOf.set(piece, afterInserts(piece, host, shown));
  }
  // A piece inside another shows only when that one shows. In a cycle, or below the nesting
  // limit, none of the chain would show, so the first such piece shows at the end instead.
  const shows = (piece: FollowingText): boolean => {
    let current = piece;
    for (let depth = 0; depth <= MAX_FOLLOW_NESTING; depth += 1) {
      const parent = parentOf.get(current);
      if (!parent) return true;
      current = parent.piece;
    }
    return false;
  };
  for (;;) {
    const stuck = shown.incoming.find((piece) => parentOf.has(piece) && !shows(piece));
    if (!stuck) break;
    parentOf.delete(stuck);
  }
  const atPosition = new Map<number, MutableSlot>();
  const inside = new Map<FollowingText, Map<number, MutableSlot>>();
  const atEnd: FollowingText[] = [];
  const atStart: FollowingText[] = [];
  const slotIn = <K>(map: Map<K, MutableSlot>, key: K): MutableSlot => {
    let slot = map.get(key);
    if (!slot) {
      slot = { before: [], after: [] };
      map.set(key, slot);
    }
    return slot;
  };
  const { identities, hidden, sides } = shown;
  for (const piece of shown.incoming) {
    if (piece.atStart) {
      atStart.push(piece);
      continue;
    }
    const position = pastNodes(piece, firstShown.get(piece.after), identities, sides, hidden);
    const parent = parentOf.get(piece);
    let slot: MutableSlot | null = null;
    if (position !== undefined) slot = slotIn(atPosition, position);
    else if (parent) {
      let slots = inside.get(parent.piece);
      if (!slots) {
        slots = new Map();
        inside.set(parent.piece, slots);
      }
      slot = slotIn(slots, pastNodes(piece, parent.index, idsOf(parent.piece), sides));
    }
    if (!slot) atEnd.push(piece);
    else if (piece.before) slot.before.push(piece);
    else slot.after.push(piece);
  }
  return { atPosition, inside, atEnd, atStart };
}

/**
 * The position beyond the nodes that stood between the text and its anchor, as the tab that
 * `Q` was typed in front of in `Q>Two`.
 */
function pastNodes<At extends number | undefined>(
  piece: FollowingText,
  anchor: At,
  { ids, items }: Pick<TextIdentities, 'ids' | 'items'>,
  sides: NodeSides | undefined,
  hidden?: ReadonlySet<number>
): At | number {
  if (anchor === undefined || !sides) return anchor;
  const step = piece.before ? -1 : 1;
  let found: number = anchor;
  for (let at = anchor + step; at >= 0 && at < ids.length && ids[at] === null; at += step) {
    if (!hidden?.has(at) && sides.isBetween(piece, items[at]!)) found = at;
  }
  return found;
}

/** The characters and nodes of a piece, in the order it shows them. */
const idsOf = ({ identities, items }: FollowingText) => ({ ids: identities, items });

/** The first visible match wins. Incoming text can host only another piece. */
function findAnchors(shown: ShownText) {
  const firstShown = new Map<string, number>();
  const firstInPiece = new Map<string, PiecePosition>();
  const result = { firstShown, firstInPiece };
  // A formatting change reads every paragraph. Most have nothing to place.
  if (shown.incoming.length === 0) return result;
  const missing = new Set<string>();
  for (const piece of shown.incoming) missing.add(piece.after);

  const { ids, nodes } = shown.identities;
  for (const [position, identity] of nodes) {
    if (shown.hidden.has(position) || !missing.delete(identity)) continue;
    firstShown.set(identity, position);
  }
  if (!missing.size) return result;
  for (let position = 0; position < ids.length; position += 1) {
    const identity = ids[position];
    if (!identity || !missing.has(identity) || shown.hidden.has(position)) continue;
    firstShown.set(identity, position);
    missing.delete(identity);
    if (!missing.size) return result;
  }

  // Index only anchors that the paragraph did not resolve. A joined
  // paragraph can have thousands of incoming characters and one anchor.
  if (shown.incoming.length === 1) return result;
  for (const piece of shown.incoming) {
    const identities = shown.sides?.identitiesOf(piece) ?? piece.identities;
    for (let index = 0; index < identities.length; index += 1) {
      const identity = identities[index];
      if (!identity || !missing.delete(identity)) continue;
      firstInPiece.set(identity, { piece, index });
      if (!missing.size) return result;
    }
  }
  return result;
}

/**
 * The character of `host.piece` that `piece` shows after: its anchor, or past the anchor,
 * the host's characters inserted after the anchor, as Yjs orders a later insert after one
 * character before the text that followed it. Read where the host stands in this paragraph's
 * own text, which records each character's insert origin.
 */
function afterInserts(piece: FollowingText, host: PiecePosition, shown: ShownText): PiecePosition {
  if (piece.before) return host;
  const { positions, items } = host.piece;
  const { items: here, origins } = shown.identities;
  const anchor = items[host.index];
  // Only a host that stands in this text, item for item, has its origins here.
  if (anchor === undefined || here[positions[host.index]!] !== anchor) return host;
  // The character that followed the anchor in its own insert came with it, not after it.
  const sameInsert = (item: string): boolean => isNextClock(anchor, item);
  const inserted = new Set<string>();
  let index = host.index;
  for (let next = index + 1; next < positions.length; next += 1) {
    const item = items[next]!;
    const position = positions[next]!;
    const origin = here[position] === item ? origins[position] : null;
    const afterAnchor = origin === anchor && !sameInsert(item);
    if (!afterAnchor && !(origin !== null && inserted.has(origin))) break;
    inserted.add(item);
    index = next;
  }
  return { piece: host.piece, index };
}
