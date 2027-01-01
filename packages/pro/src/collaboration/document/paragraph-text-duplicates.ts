/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import * as Y from 'yjs';
import type { LogicalId } from './identity.ts';
import { originOfClock, type Identity, type TextIdentities } from './paragraph-text-identity.ts';
import type { FollowingText } from './paragraph-text-follow.ts';
import { parseClientClock } from './identity.ts';
import { structAt } from './yjs-items.ts';

/** How many formatting markers in front of typed text are passed to find what it was typed after. */
const MAX_MARKERS = 64;

/**
 * The first position of `text` behind the character that the item at `position` was typed after.
 * When other text stands there, it arrived at the same time and Yjs put it in front: a participant
 * who saw it would have typed behind it. Typing at the start of copied text goes in after the
 * formatting markers the copy wrote, so they are passed. An undo or redo writes typing again after
 * whatever stands in front of it then, so the first write counts. Item order and origins are alike
 * on every replica.
 */
function typedAt(text: Y.Text, identities: TextIdentities, position: number): number {
  const doc = text.doc;
  const at = parseClientClock(identities.items[position]!);
  const first = identities.restored[position] ? parseClientClock(identities.ids[position]!) : at;
  const typed = doc && at ? structAt(doc, at) : null;
  const written = doc && first ? structAt(doc, first) : null;
  if (!doc || !typed || !written || !first) return position;
  let origin = originOfClock(written, first.clock);
  for (let steps = 0; origin && steps < MAX_MARKERS; steps += 1) {
    const marker = structAt(doc, origin);
    if (!marker || marker.deleted || !(marker.content instanceof Y.ContentFormat)) break;
    origin = marker.origin;
  }
  let start = position;
  for (let item = typed.left; item; item = item.left) {
    const { client, clock } = item.id;
    const isLive = !item.deleted && item.countable;
    if (origin?.client === client && clock <= origin.clock && origin.clock < clock + item.length) {
      return isLive ? start - (clock + item.length - 1 - origin.clock) : start;
    }
    if (isLive) start -= item.length;
  }
  return origin ? position : start;
}

/**
 * Text that stands right after a hidden duplicate copy, moved to stand after the copy that
 * shows. Two peers who each write a paragraph's following text into it leave two copies; the
 * later one hides, and what only it holds, as typing one peer did there or a character the
 * other deleted from its copy, showed after all of the shown copy. Each run moved is hidden
 * where it is and becomes following text of the paragraph itself.
 */
export function besideDuplicates(
  paragraphId: LogicalId,
  text: Y.Text,
  identities: TextIdentities,
  hidden: Set<number>,
  duplicates: ReadonlySet<number>
): FollowingText[] {
  if (duplicates.size === 0) return [];
  const { ids } = identities;
  const shownHere = new Set<Identity>();
  ids.forEach((id, position) => {
    if (id !== null && !hidden.has(position)) shownHere.add(id);
  });
  const moved: FollowingText[] = [];
  for (let position = 1; position < ids.length; position += 1) {
    const after = ids[position - 1];
    if (hidden.has(position) || !duplicates.has(position - 1) || !after || !shownHere.has(after)) {
      continue;
    }
    const positions: number[] = [];
    for (let at = position; at < ids.length && !hidden.has(at); at += 1) positions.push(at);
    moved.push({
      source: paragraphId,
      after,
      before: false,
      positions,
      identities: positions.map((at) => ids[at] ?? null),
      items: positions.map((at) => identities.items[at]!),
    });
    position += positions.length;
  }
  // Text typed in front of a copy, which then hid as a duplicate, stands in front of the copy
  // that shows. Only an item the writer anchored before that character moves, and only while
  // it stands right in front of the hidden copy, so no other text is taken along.
  const claimed = new Set<number>();
  for (const following of moved) for (const position of following.positions) claimed.add(position);
  for (let start = 0; start < ids.length; start += 1) {
    if (!identities.starts[start] || hidden.has(start) || claimed.has(start)) continue;
    const anchor = identities.anchors[start]?.find((candidate) => candidate.before);
    if (!anchor || !shownHere.has(anchor.identity)) continue;
    // Text typed behind a shown character stays there. A tab or picture has no identity, and
    // one of its two copies hides only later, so it does not count.
    const inFront = start > 0 && !hidden.has(start - 1) && ids[start - 1] !== null;
    if (inFront && typedAt(text, identities, start) === start) continue;
    let end = start + 1;
    while (end < ids.length && !identities.starts[end] && !hidden.has(end)) end += 1;
    if (end >= ids.length || !duplicates.has(end) || ids[end] !== anchor.identity) continue;
    const positions: number[] = [];
    for (let at = start; at < end; at += 1) positions.push(at);
    for (const at of positions) claimed.add(at);
    moved.push({
      source: paragraphId,
      after: anchor.identity,
      before: true,
      positions,
      identities: positions.map((at) => ids[at] ?? null),
      items: positions.map((at) => identities.items[at]!),
    });
  }
  for (const following of moved) for (const position of following.positions) hidden.add(position);
  return moved;
}
