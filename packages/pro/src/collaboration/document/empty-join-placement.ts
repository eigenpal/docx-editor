/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type { LogicalId } from './identity.ts';
import type { FollowingText } from './paragraph-text-follow.ts';
import type { TextIdentities } from './paragraph-text-identity.ts';

/**
 * A join of two empty paragraphs (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22) has no
 * character to follow. The first paragraph's own typing precedes the second's.
 * Copies from a later join follow both. Yjs can put a copy first when two inserts
 * had no left neighbor. Use the same placement for viewing and adopting that text.
 */
export function atEmptyJoin(
  paragraph: LogicalId,
  text: TextIdentities,
  hidden: Set<number>,
  incoming: readonly FollowingText[]
): readonly FollowingText[] {
  const boundary = (piece: FollowingText) => piece.atStart && piece.joinRank;
  // A later undo can leave only the moved suffix and concurrent original text.
  // The suffix went into an empty paragraph, so it names no character on its left.
  const unanchoredCopy = text.moved[0] && text.copiedAfter[0]?.length === 0;
  if (!unanchoredCopy && !incoming.some(boundary)) return incoming;
  const own: number[] = [];
  let beforeCopy = true;
  let native = true;
  let reorder = false;
  for (let at = 0; at < text.ids.length; at++) {
    if (hidden.has(at)) continue;
    if (text.moved[at]) {
      beforeCopy = false;
      native = false;
    } else if (text.starts[at] && !text.lefts[at]) {
      // Typing explicitly anchored in front of the copy belongs with that copy.
      native = !text.anchors[at]?.some((anchor) => anchor.before);
    }
    if (!native || !text.ids[at]) continue;
    if (!beforeCopy) reorder = true;
    own.push(at);
  }
  if (!own.length) return incoming;
  const after = text.ids[own[own.length - 1]!]!;
  if (!reorder)
    return incoming.map((piece) =>
      boundary(piece) ? { ...piece, after, atStart: undefined } : piece
    );

  // As in besideDuplicates, place the paragraph's own displaced characters as one
  // piece. Hide their old positions so save, adoption, and undo each see them once.
  for (const position of own) hidden.add(position);
  const prefix: FollowingText = {
    source: paragraph,
    after,
    before: false,
    atStart: true,
    positions: own,
    identities: own.map((at) => text.ids[at]!),
    items: own.map((at) => text.items[at]!),
  };
  return [prefix, ...incoming];
}
