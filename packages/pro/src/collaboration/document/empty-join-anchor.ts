/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Where text typed into an empty paragraph shows after a join removes that paragraph.
 *
 * A join of a paragraph that holds no text moves no character, so text a peer types there
 * meanwhile has nothing to follow. The join records the character its survivor showed last
 * (`NODE_JOINED_AFTER_FIELD`): typed text shows right after that character, wherever it shows,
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
import { placeFollowingText, type FollowingPlacement } from './paragraph-text-placement.ts';
import { marksOfText } from './paragraph-text-marks.ts';
import { MAX_JOIN_SEQUENCE } from './schema.ts';

/**
 * A paragraph can gain a suffix from another join while its own original content
 * is still empty. A peer can type at that empty boundary before seeing either join.
 * Preserve it across the next join, without treating deleted native text as a move.
 * Check the move marks by span. An ordinary paragraph stops at its first character.
 */
export function hasEmptyJoinBoundary(registry: DocumentRegistry, id: LogicalId): boolean {
  const text = registry.inline.textOf(id);
  if (!text) return false;
  if (text.length === 0 || registry.adoption.lastSequence(id, null) > 0) return true;
  const marks = marksOfText(text);
  for (let item = text._start; item; item = item.right) {
    if (item.deleted || !item.countable) continue;
    if (!(item.content instanceof Y.ContentString)) return false;
    const end = item.id.clock + item.length;
    for (let clock = item.id.clock; clock < end;) {
      const move = marks.origin('move', item.id.client, clock);
      if (!move || move.firstClock + move.length <= clock) return false;
      clock = move.firstClock + move.length;
    }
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
function lastShownCharacter(registry: DocumentRegistry, paragraphId: LogicalId): string | null {
  const text = registry.inline.textOf(paragraphId);
  if (!text) return null;
  const shown = registry.inline.viewOf(paragraphId).shown(text);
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
 * The `joinedAfter` value for a paragraph an edit joins into `survivor`, read before the edit
 * writes its text: the survivor's last shown character, and one more than the last sequence after
 * that character, even if another paragraph held it then. An empty survivor uses the sequence
 * alone, counted over earlier joins at its start.
 */
export function emptyJoinAnchor(registry: DocumentRegistry, survivor: LogicalId): string {
  const identity = lastShownCharacter(registry, survivor);
  const sequence = registry.adoption.lastSequence(survivor, identity);
  // At the limit use the existing deterministic tie break. Never write an unreadable value.
  return `${Math.min(sequence + 1, MAX_JOIN_SEQUENCE)}~${identity ?? ''}`;
}
