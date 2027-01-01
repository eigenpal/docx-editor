/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type { JoinBoundaries } from './join-sequences.ts';
import type { LogicalId } from './identity.ts';
import type { FollowingText } from './paragraph-text-follow.ts';
import type { TextIdentities } from './paragraph-text-identity.ts';

/** A join follows either the start of the paragraph or its last visible character. */
function boundary(piece: FollowingText): string | null | undefined {
  if (piece.before || !piece.joinRank?.[0]) return undefined;
  return piece.atStart ? null : piece.after;
}

/**
 * When a character moves, the rest of its word and a later joined
 * paragraph (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22) can both follow it.
 * Resolve that conflict once at the destination. Put the continuation
 * first if both letters came from the same source. A suffix from another
 * paragraph stays after the joined text. Preserve order within each group.
 */
function continuationsFirst(
  incoming: readonly FollowingText[],
  original: (identity: string) => LogicalId | null
): readonly FollowingText[] {
  if (incoming.length < 2) return incoming;
  let joined: Set<string> | undefined;
  let first: Set<FollowingText> | undefined;
  // Incoming pieces arrive in join order, followed by unranked pieces.
  for (const piece of incoming) {
    const key = boundary(piece);
    if (key) (joined ??= new Set()).add(key);
    if (piece.joinRank || piece.before || !joined?.has(piece.after)) continue;
    const id = piece.identities[0];
    if (id && original(piece.after) === piece.source && original(id) === piece.source)
      (first ??= new Set()).add(piece);
  }
  if (!first) return incoming;
  return [...first, ...incoming.filter((piece) => !first.has(piece))];
}

/**
 * What the character at `at` stood behind: its live left neighbor, or the nearest deleted one
 * that shows again in front of it (`inFront`), as after an undo of a split.
 */
function leftOf(
  text: TextIdentities,
  at: number,
  inFront: ReadonlySet<string | null>
): string | null {
  const live = text.lefts[at] ?? null;
  const deleted = live === null ? text.behindDeleted.get(at) : undefined;
  return deleted?.find((identity) => inFront.has(identity)) ?? live;
}

/** A restored character can refer to an earlier neighbor without a live left origin. */
function continuesLeft(
  text: TextIdentities,
  at: number,
  anchor: string | null,
  left: ReadonlySet<string> | undefined,
  inFront: ReadonlySet<string | null>
) {
  const prior = leftOf(text, at, inFront);
  if (prior === anchor || (prior && left?.has(prior))) return true;
  return text.anchors[at]?.some(
    (a) => !a.before && (left?.has(a.identity) || (prior === null && a.identity === anchor))
  );
}

/**
 * The characters of copies that stood in front of typing, or of a picture, a tab or a break,
 * here (`^` marks). They stay there: text joined behind it names the character it follows.
 */
function leadingCopies(text: TextIdentities, moved: (at: number) => boolean): ReadonlySet<string> {
  const { ids, items, nodes, starts, copiedAfter, copiedBefore } = text;
  const leads = new Set<string>();
  if (copiedBefore.size === 0) return leads;
  const typed = new Set<string | null>();
  ids.forEach((id, at) => {
    if (!moved(at) && !text.deleted[at]) typed.add(id ?? nodes.get(at) ?? items[at]!);
  });
  const addRun = (at: number): void => {
    for (let next = at; next < ids.length && (next === at || !starts[next]); next += 1)
      if (ids[next]) leads.add(ids[next]!);
  };
  // Read right to left: a copy can stand in front of another leading copy.
  for (const [at, front] of [...copiedBefore].reverse())
    if (moved(at) && (typed.has(front) || leads.has(front))) addRun(at);
  // The next run of one piece names the last character of the run in front of it.
  for (let at = 1; leads.size > 0 && at < ids.length; at += 1) {
    const prior = ids[at - 1];
    if (!prior || !leads.has(prior) || !starts[at] || !moved(at)) continue;
    if (copiedAfter[at]?.[0] === prior) addRun(at);
  }
  return leads;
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
  pieces: readonly FollowingText[],
  original: (identity: string) => LogicalId | null,
  recorded: JoinBoundaries | undefined,
  observed?: Map<string | null, string>
): readonly FollowingText[] {
  const incoming = continuationsFirst(pieces, original);
  if (!observed && !incoming.length && !recorded) return incoming;
  const hasCopies = text.moved.includes(true);
  if (!observed && !incoming.length && !hasCopies) return incoming;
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
  const isCopy = (at: number): boolean => text.moved[at] === true && !local.has(text.ids[at]!);
  const leads = leadingCopies(text, isCopy);
  const moved = (at: number) => isCopy(at) && !leads.has(text.ids[at]!);

  // A before anchor can name a moved character, or a peer's original typing.
  // Read right to left so a prefix of a prefix follows the same group.
  const suffix = text.hasAnchors || text.hasLeadingAnchors ? new Set<string>() : null;
  if (suffix)
    for (let at = text.ids.length - 1; at >= 0; at--) {
      const id = text.ids[at];
      if (
        id &&
        ((moved(at) && !text.deleted[at]) ||
          text.anchors[at]?.some((a) => a.before && suffix.has(a.identity)))
      )
        suffix.add(id);
    }

  // Visit each region once, even if several paragraphs joined after one character.
  // A copy used as an anchor already places delayed text inside adopted content.
  const after = observed ?? new Map<string | null, string>();
  const displaced: FollowingText[] = [];
  let anchor: string | null | undefined = recorded?.has(null) ? null : undefined;
  let last: string | null = null;
  // Several writers can continue the same left character while a peer copies
  // the joined text. Their inserts can land on opposite sides of that copy.
  // Remember the left characters in this region for the duration of this read.
  const left = hasCopies ? new Set<string>() : undefined;
  let right: number[] = [];
  let native = true;
  let reorder = false;
  const finish = () => {
    if (anchor === undefined || last === null) return;
    after.set(anchor, last);
    if (!reorder) return;
    // Keep the original typing in place. A peer can insert between its
    // characters while the later paragraph (w:p, CT_P, §17.3.1.22) moves.
    // Moving the typing instead would leave the peer editing a hidden copy.
    for (const position of right) hidden.add(position);
    displaced.push({
      source: paragraph,
      displaced: true,
      after: last,
      before: false,
      positions: right,
      identities: right.map((at) => text.ids[at] ?? null),
      items: right.map((at) => text.items[at]!),
    });
  };
  const inFront = new Set<string | null>();
  for (let at = 0; at < text.ids.length; at++) {
    if (at > 0) inFront.add(text.ids[at - 1]!);
    if (hidden.has(at)) continue;
    const id = text.ids[at];
    if (id && !moved(at) && (anchors.delete(id) || recorded?.has(id))) {
      finish();
      anchor = id;
      last = null;
      left?.clear();
      right = [];
      native = true;
      reorder = false;
      continue;
    }
    if (anchor === undefined || (id && leads.has(id))) continue;
    if (moved(at)) {
      native = false;
    } else if (text.starts[at] && continuesLeft(text, at, anchor, left, inFront)) {
      native =
        !suffix || (!suffix.has(id!) && !text.anchors[at]?.some((a) => suffix.has(a.identity)));
    }
    if (!native && id) suffix?.add(id);
    if (!native) right.push(at);
    if (!native || !id) continue;
    if (right.length) reorder = true;
    left?.add(id);
    last = id;
  }
  finish();
  const placed = !after.size
    ? incoming
    : incoming.map((piece) => {
        // Written here, a piece at the start is a copy behind the typing. Show it there now.
        const key = piece.atStart && recorded?.has(null) ? null : boundary(piece);
        const last = key === undefined ? undefined : after.get(key);
        return last ? { ...piece, after: last, atStart: undefined } : piece;
      });
  return displaced.length ? [...placed, ...displaced] : placed;
}
