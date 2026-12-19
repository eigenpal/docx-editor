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
 * along. Joins into one survivor after one character take the next sequence number, so their
 * typed text shows in the order of the joins on every replica, also when a replica had not
 * received the typing when it joined.
 */
import type { LogicalId } from './identity.ts';
import type { DocumentRegistry } from './registry.ts';
import { inlineChildren } from './paragraph-text-view.ts';
import { nodeRecordJoinedAfter } from './schema.ts';

/** The identity of the last character `paragraphId` shows, or null when it shows none. */
function lastShownCharacter(registry: DocumentRegistry, paragraphId: LogicalId): string | null {
  const text = registry.inline.textOf(paragraphId);
  if (!text) return null;
  let last: string | null = null;
  inlineChildren(
    paragraphId,
    text,
    () => null,
    registry.limits,
    // Reading the view changes nothing, so it reports no drift.
    { ...registry.inline.viewOf(paragraphId), noteDrift: () => {} },
    (character) => {
      if (character?.identity) last = character.identity;
    }
  );
  return last;
}

/**
 * The `joinedAfter` value for a paragraph an edit joins into `survivor`, read before the edit
 * writes its text: the survivor's last shown character, and one more than the joins into the
 * survivor after that character so far. Null when the survivor shows no character.
 */
export function emptyJoinAnchor(registry: DocumentRegistry, survivor: LogicalId): string | null {
  const identity = lastShownCharacter(registry, survivor);
  if (identity === null) return null;
  let sequence = 0;
  for (const source of registry.adoption.sourcesOf(survivor)) {
    const joined = nodeRecordJoinedAfter(registry.schema.nodes.get(source));
    if (joined?.identity === identity && joined.sequence > sequence) sequence = joined.sequence;
  }
  return `${sequence + 1}~${identity}`;
}
