/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Where text typed into an empty paragraph shows after a join removes that paragraph.
 *
 * A join of a paragraph that holds no text moves no character, so text a peer types there
 * meanwhile has nothing to follow. The join records its position in the survivor
 * (`NODE_JOINED_AFTER_FIELD`). Typed text follows the character at that position,
 * as text typed after it would. A later join that adds text to the survivor then adds it after
 * the typed text, and a join that moves the survivor's text elsewhere takes the typed text
 * along. Joins after one character take the next sequence number, so the
 * typed text of joins one after another shows in the order of the joins. A survivor that shows
 * no character records the sequence number alone.
 */
import * as Y from 'yjs';
import type { LogicalId } from './identity.ts';
import type { DocumentRegistry } from './registry.ts';
import type { FollowingText } from './paragraph-text-follow.ts';
import { compareJoinRanks } from './paragraph-text-follow-reads.ts';
import { joinAnchors } from './paragraph-text-identity.ts';
import { INLINE_FIELD } from './paragraph-text.ts';
import { placeFollowingText, type FollowingPlacement } from './paragraph-text-placement.ts';
import type { SplitCut } from './paragraph-text-split-diff.ts';
import {
  MAX_JOIN_SEQUENCE,
  NODE_JOINED_AFTER_FIELD,
  joinRankOf,
  nodeRecordJoinedAfter,
  nodeRecordReplacedBy,
  nodeRecordTombstoned,
} from './schema.ts';

/**
 * A join can put text into a previously empty paragraph (w:p, CT_P,
 * ECMA-376 Part 1 §17.3.1.22). Carry its boundaries when the paragraph
 * itself moves, even after an edit. A moved character alone implies no join.
 */
export function hasEmptyJoinBoundary(
  registry: DocumentRegistry,
  removed: LogicalId,
  survivor: LogicalId
): boolean {
  return (
    emptyInline(registry.inline.textOf(removed)) ||
    emptyInline(registry.inline.textOf(survivor)) ||
    showsNothing(registry, removed) ||
    registry.adoption.boundariesOf(removed) !== undefined
  );
}

/**
 * Whether `paragraphId` holds text and shows none of it, because a split took away the text
 * which it follows. Somebody who joins that paragraph sees an empty one.
 */
function showsNothing(registry: DocumentRegistry, paragraphId: LogicalId): boolean {
  const text = registry.inline.textOf(paragraphId);
  if (!text) return false;
  const shown = registry.inline.viewOf(paragraphId).shown(text);
  return shown.incoming.length === 0 && shown.hidden.size >= text.length;
}

// Empty runs and text elements use anchors (w:r, CT_R, §17.3.2.25 and
// w:t, CT_Text, §17.3.3.31). A bookmark or a picture has a node ID instead.
function emptyInline(text: Y.Text | null): boolean {
  if (!text) return false;
  if (!text.length) return true;
  for (let item = text._start; item; item = item.right) {
    if (item.deleted || !item.countable) continue;
    if (
      !(item.content instanceof Y.ContentEmbed) ||
      (item.content.embed as { a?: unknown } | null)?.a !== 1 ||
      (item.content.embed as { n?: unknown }).n !== undefined
    )
      return false;
  }
  return true;
}

/**
 * The positions of `text` that hold characters, as runs from the end: the view places
 * following text only at characters, never at an embed. Walks the text's items, not its
 * characters.
 */
function characterRuns(text: Y.Text): { start: number; end: number }[] {
  const runs: { start: number; end: number }[] = [];
  let position = 0;
  for (let item = text._start; item; item = item.right) {
    if (item.deleted || !item.countable) continue;
    if (item.content instanceof Y.ContentString)
      runs.push({ start: position, end: position + item.length });
    position += item.length;
  }
  return runs.reverse();
}

/** The last identity `pieces` show, inner pieces included, read from the end. */
function lastInPieces(
  pieces: readonly FollowingText[],
  placement: FollowingPlacement
): string | null {
  for (let at = pieces.length - 1; at >= 0; at -= 1) {
    const piece = pieces[at]!;
    const slots = placement.inside.get(piece);
    for (let index = piece.identities.length - 1; index >= 0; index -= 1) {
      const slot = slots?.get(index);
      const last =
        (slot ? lastInPieces(slot.after, placement) : null) ??
        piece.identities[index] ??
        (slot ? lastInPieces(slot.before, placement) : null);
      if (last !== null) return last;
    }
  }
  return null;
}

/**
 * The identity of the last character `paragraphId` shows, or null when it shows none. It
 * reads the view from the end: the paragraph's characters and the following text placed
 * among them, in the order the view shows them, so a long paragraph is not decoded.
 */
function lastShownCharacter(
  registry: DocumentRegistry,
  paragraphId: LogicalId,
  observed?: Map<string | null, string>
): string | null {
  const text = registry.inline.textOf(paragraphId);
  if (!text) return null;
  const shown = registry.inline.viewOf(paragraphId).shown(text, observed);
  const placement = placeFollowingText(shown);
  const atEnd = lastInPieces(placement.atEnd, placement);
  if (atEnd !== null) return atEnd;
  const { ids } = shown.identities;
  for (const run of characterRuns(text)) {
    for (let position = run.end - 1; position >= run.start; position -= 1) {
      if (shown.hidden.has(position)) continue;
      const slot = placement.atPosition.get(position);
      const last =
        (slot ? lastInPieces(slot.after, placement) : null) ??
        ids[position] ??
        (slot ? lastInPieces(slot.before, placement) : null);
      if (last !== null) return last;
    }
  }
  return lastInPieces(placement.atStart, placement);
}

/**
 * A structural edit copies the received text into the visible paragraph.
 * That copy anchors later arrivals in the same and subsequent paragraphs
 * (JoinedTextOrder). Keep the original boundary for typing still arriving
 * on its left. Only the earlier, unseen paragraphs lack a copy to follow.
 */
function unseenBeforeFirstCopy(
  registry: DocumentRegistry,
  survivor: LogicalId,
  anchor: string | null,
  sources: ReadonlySet<LogicalId>
) {
  type Rank = ReturnType<typeof joinRankOf>;
  const pending: { node: Y.Map<unknown>; rank: Rank }[] = [];
  let first: Rank | undefined;
  for (const source of sources) {
    const node = registry.schema.nodes.get(source);
    if (!node || !nodeRecordTombstoned(node) || nodeRecordReplacedBy(node) !== survivor) continue;
    const join = nodeRecordJoinedAfter(node);
    if (!join || join.identity !== anchor) continue;
    const text = node.get(INLINE_FIELD);
    if (!(text instanceof Y.Text)) continue;
    const rank = joinRankOf(node, join.sequence);
    if (!text.length) pending.push({ node, rank });
    else if (!first || compareJoinRanks(rank, first) < 0) first = rank;
  }
  return first ? pending.filter(({ rank }) => compareJoinRanks(rank, first) < 0) : pending;
}

/**
 * A peer can extend the left side of a removed paragraph break (w:p, CT_P,
 * ECMA-376 Part 1 §17.3.1.22) before the right side arrives. A split or join
 * can move that extension. Carry the visible boundary with its last character
 * while the old paragraph still shows which side each character belongs to.
 * A subsequent join in this same transaction must count those earlier breaks.
 */
export function moveJoinBoundaries(
  registry: DocumentRegistry,
  cuts: readonly SplitCut[],
  joins?: ReadonlyMap<LogicalId, LogicalId>
): ReadonlyMap<string, number> | undefined {
  if (!cuts.length && !joins?.size) return;
  const paragraphs = new Set<LogicalId>();
  for (const cut of cuts) if (cut.nodeId !== null) paragraphs.add(cut.paragraphId);
  // Appending a paragraph leaves the survivor in place. Moving only the
  // unseen members of its boundary would put the visible ones ahead of it.
  joins?.forEach((_, from) => paragraphs.add(from));
  const moved = new Map<string, number>();
  for (const id of paragraphs) {
    const boundaries = registry.adoption.boundariesOf(id);
    if (!boundaries) continue;
    const text = registry.inline.textOf(id);
    if (!text) continue;
    const observed = new Map<string | null, string>();
    registry.inline.follow.shown(id, text, observed);
    for (const [anchor, last] of observed) {
      const sources = boundaries.get(anchor);
      if (!sources || anchor === last) continue;
      for (const { node, rank } of unseenBeforeFirstCopy(registry, id, anchor, sources)) {
        const [sequence] = rank;
        node.set(NODE_JOINED_AFTER_FIELD, `${sequence}~${last}`);
        moved.set(last, Math.max(moved.get(last) ?? 0, sequence));
      }
    }
  }
  return moved;
}

/**
 * The last visible letter can come from an earlier joined paragraph (w:p,
 * CT_P, ECMA-376 Part 1 §17.3.1.22). Its remaining letters can arrive later.
 * Keep those paragraphs at one boundary and order them by join sequence.
 * Read the original identity even when a formatting edit copied the letter.
 * A split can move it to a different survivor. Use its own position there.
 */
function joinBoundary(registry: DocumentRegistry, survivor: LogicalId): string | null {
  const observed = registry.adoption.boundariesOf(survivor)
    ? new Map<string | null, string>()
    : undefined;
  const last = lastShownCharacter(registry, survivor, observed);
  if (!last || !observed) return last;
  // Either side can arrive first. A left-hand continuation extends the
  // existing boundary. A right-hand one belongs to its original join.
  for (const [anchor, end] of observed) if (last === end) return anchor;
  const previous = registry.inline.follow.joinOf(last);
  if (previous?.paragraph !== survivor) return last;
  return previous.atStart ? null : (previous.anchors?.[0] ?? last);
}

/** A deleted paragraph may have moved its last letter or passed its boundary to another join. */
export function canRedoJoin(
  registry: DocumentRegistry,
  source: LogicalId,
  survivor: LogicalId,
  anchor: string
): boolean {
  const text = registry.inline.textOf(survivor);
  if (!text) return false;
  const [sequence, identity] = anchor.split('~');
  return registry.inline.follow.canRedoJoin(source, {
    paragraph: survivor,
    atStart: !identity,
    ...(identity ? { anchors: joinAnchors(text, identity) } : {}),
    joinRank: joinRankOf(registry.schema.nodes.get(source), Number(sequence)),
  });
}

/**
 * Redo keeps the place of the break even if the last letter moved in a split.
 * When the other writer replaced that letter (w:t, CT_Text, ECMA-376 Part 1
 * §17.3.3.31), use the new end of the same paragraph. Leave shared boundaries
 * alone. Their sequence orders text from several removed paragraphs.
 */
export function redoJoinAnchor(
  registry: DocumentRegistry,
  source: LogicalId,
  survivor: LogicalId,
  anchor: string
): string {
  const [sequence, identity] = anchor.split('~');
  if (
    !identity ||
    registry.isTombstoned(source) ||
    registry.isTombstoned(survivor) ||
    registry.adoption.boundariesOf(survivor) ||
    registry.inline.follow.holdersOf(identity).length
  ) {
    return anchor;
  }
  const last = lastShownCharacter(registry, survivor);
  return last ? `${sequence}~${last}` : anchor;
}

/**
 * Count joins at the same character even after a move. At the start of
 * an empty paragraph the sequence belongs to the paragraph itself.
 */
export function emptyJoinAnchor(
  registry: DocumentRegistry,
  survivor: LogicalId,
  moved?: ReadonlyMap<string, number>
): string {
  const identity = joinBoundary(registry, survivor);
  const sequence = Math.max(
    registry.adoption.lastSequence(survivor, identity),
    identity ? (moved?.get(identity) ?? 0) : 0
  );
  // At the limit use the existing deterministic tie break. Never write an unreadable value.
  return `${Math.min(sequence + 1, MAX_JOIN_SEQUENCE)}~${identity ?? ''}`;
}
