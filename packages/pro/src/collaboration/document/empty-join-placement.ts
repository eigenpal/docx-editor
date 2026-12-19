/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type { JoinBoundaries } from './join-sequences.ts';
import type { LogicalId } from './identity.ts';
import type { FollowingText } from './paragraph-text-follow.ts';
import type { TextIdentities } from './paragraph-text-identity.ts';
import { STAY } from './paragraph-text-moves.ts';

/** A join follows either the start of the paragraph or its last visible character. */
function boundary(piece: FollowingText): string | null | undefined {
  if (piece.before || !piece.joinRank?.[0]) return undefined;
  return piece.atStart ? null : piece.after;
}

/**
 * When one writer removes a break (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22),
 * concurrent typing to its left precedes typing to its right. Text copied from
 * a subsequent join follows both. Yjs can put a copy first when two inserts
 * had the same left neighbor. Use one order for viewing and adopting that text.
 */
export function atEmptyJoin(
  paragraph: LogicalId,
  text: TextIdentities,
  hidden: Set<number>,
  incoming: readonly FollowingText[],
  recorded: JoinBoundaries | undefined
): readonly FollowingText[] {
  if (!incoming.length && (!recorded || !text.moved.includes(true))) return incoming;
  const anchors = new Set<string>();
  for (const piece of incoming) {
    const key = boundary(piece);
    if (key) anchors.add(key);
  }
  if ((!recorded && !anchors.size) || !text.moved.includes(false)) return incoming;

  // An edit can adopt the paragraph's own displaced typing. Its original stays
  // hidden in this text. The local copy belongs on the same side of the break.
  const local = new Set<string>();
  for (const at of hidden) {
    const id = text.ids[at];
    if (id && !text.moved[at] && !text.deleted[at]) local.add(id);
  }
  const moved = (at: number) => text.moved[at] && !local.has(text.ids[at]!);

  // A before anchor can name a moved character, or a peer's original typing.
  // Read right to left so a prefix of a prefix follows the same group.
  const suffix = text.hasAnchors || text.hasLeadingAnchors ? new Set<string>() : null;
  if (suffix)
    for (let at = text.ids.length - 1; at >= 0; at--) {
      const id = text.ids[at];
      if (id && (moved(at) || text.anchors[at]?.some((a) => a.before && suffix.has(a.identity))))
        suffix.add(id);
    }

  // Visit each region once, even if several paragraphs joined after one character.
  // A copy used as an anchor already places delayed text inside adopted content.
  const after = new Map<string | null, string>();
  const displaced: FollowingText[] = [];
  let anchor: string | null | undefined = recorded?.has(null) ? null : undefined;
  let own: number[] = [];
  let beforeCopy = true;
  let native = true;
  let reorder = false;
  const finish = () => {
    if (anchor === undefined || !own.length) return;
    const last = text.ids[own[own.length - 1]!]!;
    if (!reorder) {
      after.set(anchor, last);
      return;
    }
    // As in besideDuplicates, place the displaced characters as one piece.
    // Hide their old positions so save, adoption, and undo each see them once.
    for (const position of own) hidden.add(position);
    displaced.push({
      source: paragraph,
      // A displaced prefix has no predecessor at the paragraph start. Adoption
      // copies this anchor. Naming the last letter would move the entire prefix
      // with that letter when Enter splits the run (w:r, CT_R, §17.3.2.25).
      after: anchor ?? STAY,
      before: false,
      ...(anchor === null ? { atStart: true as const } : {}),
      positions: own,
      identities: own.map((at) => text.ids[at]!),
      items: own.map((at) => text.items[at]!),
    });
  };
  for (let at = 0; at < text.ids.length; at++) {
    if (hidden.has(at)) continue;
    const id = text.ids[at];
    if (id && !moved(at) && (anchors.delete(id) || recorded?.has(id))) {
      finish();
      anchor = id;
      own = [];
      beforeCopy = native = true;
      reorder = false;
      continue;
    }
    if (anchor === undefined) continue;
    if (moved(at)) {
      beforeCopy = false;
      native = false;
    } else if (text.starts[at] && text.lefts[at] === anchor) {
      // Restored typing can name the copy as an anchor even without a live left neighbor.
      native =
        !suffix || (!suffix.has(id!) && !text.anchors[at]?.some((a) => suffix.has(a.identity)));
    }
    if (!native && id) suffix?.add(id);
    if (!native || !id) continue;
    if (!beforeCopy) reorder = true;
    own.push(at);
  }
  finish();
  const placed = !after.size
    ? incoming
    : incoming.map((piece) => {
        const key = boundary(piece);
        const last = key === undefined ? undefined : after.get(key);
        return last ? { ...piece, after: last, atStart: undefined } : piece;
      });
  return displaced.length ? [...displaced, ...placed] : placed;
}
