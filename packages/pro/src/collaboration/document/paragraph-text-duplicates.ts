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
import { structAt, type ItemId } from './yjs-items.ts';

/** How many markers and deleted characters are passed to find what text was typed after. */
const MAX_PASSED = 1024;

const isSame = (a: ItemId, b: ItemId): boolean => a.client === b.client && a.clock === b.clock;

/**
 * Whether the item at `position` was typed right behind the character that stands in front of it.
 * Otherwise that character arrived at the same time and Yjs put it in front.
 *
 * Typing at the start of copied text goes in after the formatting markers the copy wrote, and the
 * character it was typed after can be deleted since, so both are passed. A character written right
 * in front of a passed item also stands in front of the typing. An undo or redo writes typing again
 * after whatever stands in front of it then, so the first write counts. Deleted text is read one
 * clock at a time, because garbage collection merges it differently on each replica.
 */
function typedBehindFront(text: Y.Text, identities: TextIdentities, position: number): boolean {
  const doc = text.doc;
  const front = parseClientClock(identities.items[position - 1]!);
  const next = doc && front ? structAt(doc, front)?.rightOrigin : null;
  const first = identities.restored[position] ? identities.ids[position] : null;
  let at = parseClientClock(first ?? identities.items[position]!);
  for (let steps = 0; doc && front && at && steps < MAX_PASSED; steps += 1) {
    const item = structAt(doc, at);
    const origin: ItemId | null = item ? originOfClock(item, at.clock) : null;
    const before = origin ? structAt(doc, origin) : null;
    if (!origin || !before) return false;
    if (!before.deleted && before.countable) return isSame(front, origin);
    if (next && isSame(next, origin)) return true;
    at = origin;
  }
  return false;
}

/**
 * Text that stands right after a hidden duplicate copy, moved to stand after the copy that
 * shows. Two peers who each write a paragraph's following text into it leave two copies; the
 * later one hides, and what only it holds, as typing one peer did there or a character the
 * other deleted from its copy, showed after all of the shown copy. Each run moved is hidden
 * where it is and becomes following text of the paragraph itself.
 *
 * Two undos that each put back an overlapping part of deleted text (`w:t`, CT_Text, ECMA-376
 * Part 1 §17.3.3.31) leave a hidden copy too, in front of text nobody wrote after it. Such text
 * keeps its place ({@link writtenBehind}).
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
    const run = new Set<Identity>([after]);
    const positions: number[] = [];
    for (let at = position; at < ids.length && !hidden.has(at); at += 1) {
      if (!writtenBehind(identities, at, run, shownHere)) break;
      positions.push(at);
      const id = ids[at];
      if (id) run.add(id);
    }
    if (positions.length === 0) continue;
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
    if (inFront && typedBehindFront(text, identities, start)) continue;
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

/**
 * Whether the character at `position` was written after one of `run`, the hidden copy and the
 * text moved with it so far: it names that one as what it stands behind, or as the nearest one
 * it was written after that this paragraph shows. A copy a move wrote always counts, as one join
 * writes the copies side by side. Other text only stands there because an undo put the copy in
 * front of it.
 */
function writtenBehind(
  identities: TextIdentities,
  position: number,
  run: ReadonlySet<Identity>,
  shownHere: ReadonlySet<Identity>
): boolean {
  if (!identities.starts[position] || identities.moved[position]) return true;
  if (identities.leftItems[position] === identities.items[position - 1]) return true;
  const left = identities.lefts[position];
  if (left && run.has(left)) return true;
  const named =
    identities.copiedAfter[position] ??
    identities.anchors[position]
      ?.filter((anchor) => !anchor.before)
      .map(({ identity }) => identity);
  const nearest = named?.find((identity) => shownHere.has(identity));
  return nearest !== undefined && run.has(nearest);
}
