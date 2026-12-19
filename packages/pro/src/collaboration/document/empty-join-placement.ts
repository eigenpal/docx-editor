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
  if (!text.moved.includes(false) || (!incoming.some(boundary) && !text.moved.includes(true)))
    return incoming;
  // A before anchor can name a moved character, or a peer's original typing.
  // Read right to left so a prefix of a prefix follows the same group.
  const suffix = text.hasAnchors || text.hasLeadingAnchors ? new Set<string>() : null;
  if (suffix)
    for (let at = text.ids.length - 1; at >= 0; at--) {
      const id = text.ids[at];
      if (
        id &&
        (text.moved[at] || text.anchors[at]?.some((a) => a.before && suffix.has(a.identity)))
      )
        suffix.add(id);
    }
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
      // Restored typing can name the copy as an anchor even with no live left neighbor.
      native =
        !suffix ||
        (!suffix.has(text.ids[at]!) && !text.anchors[at]?.some((a) => suffix.has(a.identity)));
    }
    if (!native && text.ids[at]) suffix?.add(text.ids[at]!);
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
