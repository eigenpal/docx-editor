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
import { MAX_JOIN_SEQUENCE } from './schema.ts';

/**
 * A join can put a suffix into a previously empty paragraph (w:p, CT_P,
 * ECMA-376 Part 1 §17.3.1.22). Preserve that start on the next join, even
 * after an edit to the suffix. A moved character alone does not imply a join.
 */
export function hasEmptyJoinBoundary(
  registry: DocumentRegistry,
  removed: LogicalId,
  survivor: LogicalId
): boolean {
  return (
    registry.inline.textOf(removed)?.length === 0 ||
    registry.inline.textOf(survivor)?.length === 0 ||
    registry.adoption.lastSequence(removed, null) > 0
  );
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
