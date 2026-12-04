/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * A moved copy an undo or redo put back competes by document order with an undo's copies too.
 *
 * A peer deletes a character a join moved, and undoes that deletion: the undo writes the
 * moved copy again, with the move's mark, so it shows where the move put it among the other
 * moved copies. When the join is undone, its own copies go, but Yjs links the deleted copy
 * to the one the peer wrote again only on the peer's replica, so the undo of the join leaves
 * that copy live. That undo also puts the character back in its first paragraph.
 *
 * A move outranks an undo's copy, so the copy put back at the join point won. Two undos'
 * copies of one character show in the later holder, and so does a moved copy put back
 * against an undo's copy: a join takes text back to an earlier paragraph, so the undone
 * join's copy in the later paragraph shows, and a split takes it on to a later one, so a
 * split put back again shows there. Every replica reads the same marks and the same order,
 * in either order of the two undos, and also when they reach a replica together.
 */
import type { LogicalId } from './identity.ts';
import type { IdentityRun } from './paragraph-identity-index.ts';
import type { TextIdentities } from './paragraph-text-identity.ts';

/** A paragraph that holds a run of copies, as the identity index lists it. */
export interface HolderEntry {
  readonly run: IdentityRun;
  readonly paragraph: LogicalId;
}

/**
 * Split `entries` (copies a move wrote) into the copies a move wrote and the moved copies an
 * undo or redo put back. An entry whose text cannot be read counts as moved.
 */
export function splitReputCopies(
  entries: readonly HolderEntry[],
  identitiesOf: (paragraphId: LogicalId) => TextIdentities | null
): { readonly moved: HolderEntry[]; readonly reput: HolderEntry[] } {
  const moved: HolderEntry[] = [];
  const reput: HolderEntry[] = [];
  for (const entry of entries) {
    const identities = identitiesOf(entry.paragraph);
    if (!identities) {
      moved.push(entry);
      continue;
    }
    const { run } = entry;
    const kinds = new Map<number, boolean>();
    identities.clients.forEach((client, position) => {
      const clock = identities.clocks[position]!;
      if (client !== run.client || clock < run.start || clock >= run.end) return;
      if (!identities.moved[position] || identities.deleted[position]) return;
      // A clock that a move's own copy holds there counts as moved.
      kinds.set(clock, kinds.get(clock) === false ? false : identities.reput[position] === true);
    });
    // Consecutive clocks of one kind make one entry again.
    let start = run.start;
    for (let clock = run.start + 1; clock <= run.end; clock += 1) {
      if (clock < run.end && kinds.get(clock) === kinds.get(start)) continue;
      const kind = kinds.get(start);
      if (kind !== undefined)
        (kind ? reput : moved).push({
          paragraph: entry.paragraph,
          run: { ...run, start, end: clock },
        });
      start = clock;
    }
  }
  return { moved, reput };
}

/**
 * Whether a paragraph holds a character only as moved copies an undo or redo put back, not
 * as a copy a move wrote itself. A paragraph whose text cannot be read counts as not.
 */
export function holdsOnlyReput(identities: TextIdentities | null, identity: string): boolean {
  if (!identities) return false;
  let reput = false;
  for (let position = 0; position < identities.ids.length; position += 1) {
    if (identities.ids[position] !== identity || !identities.moved[position]) continue;
    if (identities.deleted[position]) continue;
    if (!identities.reput[position]) return false;
    reput = true;
  }
  return reput;
}
