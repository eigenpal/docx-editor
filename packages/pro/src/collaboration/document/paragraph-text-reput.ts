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
import type { IdentityIndex, IdentityRun } from './paragraph-identity-index.ts';
import type { CopyHolderOrder } from './copy-holder-order.ts';
import type { TextIdentities } from './paragraph-text-identity.ts';

/** A paragraph that holds a run of copies, as the identity index lists it. */
export interface HolderEntry {
  readonly run: IdentityRun;
  readonly paragraph: LogicalId;
}

/**
 * A later operation can read a paragraph that an earlier operation changed
 * in the same transaction. Membership still comes from the index until
 * paragraphChanged can report the affected readers. Only a contested move
 * needs the holder's current marks. Read them once between writes.
 */
export class MovePriorities {
  private readonly changed = new Map<LogicalId, ReadonlyMap<string, boolean> | null>();

  constructor(private readonly read: (id: LogicalId) => TextIdentities | null) {}

  invalidate(id: LogicalId): void {
    this.changed.set(id, null);
  }

  indexed(id: LogicalId): void {
    this.changed.delete(id);
  }

  clear(): void {
    this.changed.clear();
  }

  /** An ordinary copy wins if the same paragraph holds both kinds of move. */
  current(id: LogicalId): ReadonlyMap<string, boolean> | null | undefined {
    const cached = this.changed.get(id);
    if (cached !== null) return cached;
    const text = this.read(id);
    if (!text) return null;
    const live = new Map<string, boolean>();
    text.ids.forEach((identity, i) => {
      if (identity && text.moved[i] && !text.deleted[i] && live.get(identity) !== false)
        live.set(identity, text.reput[i] === true);
    });
    this.changed.set(id, live);
    return live;
  }

  /** Resolve one identity with the same restore marks as a range read. */
  shownCopy(
    index: IdentityIndex,
    holders: CopyHolderOrder,
    identity: string,
    client: number,
    clock: number
  ): LogicalId | null {
    const entries = index.overlapping('move', client, clock, clock + 1);
    const first = entries[0]?.paragraph;
    const restored = index.holdersOf('restore', client, clock);
    // Only different paragraphs can need the original text to break a tie.
    if (first === undefined) return holders.lastOf(restored, identity, false);
    const last = entries.every((entry) => entry.paragraph === first)
      ? first
      : holders.lastOf(
          entries.map((entry) => entry.paragraph),
          identity,
          true
        )!;
    if (restored.length === 0 || !entries.every((entry) => this.putBack(entry, clock, identity)))
      return last;
    return holders.lastOf([last, ...restored], identity, false);
  }

  private putBack(entry: HolderEntry, clock: number, identity: string): boolean {
    const live = this.current(entry.paragraph);
    return live === undefined ? putBackAt(entry.run, clock) : live?.get(identity) === true;
  }
}

/** Number of priority changes at or before this clock. An odd count means Undo put it back. */
function changesThrough(changes: readonly number[], clock: number): number {
  let low = 0;
  let high = changes.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (changes[middle]! <= clock) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The run contains this clock. An ordinary move takes precedence over a restored copy. */
export function putBackAt(run: IdentityRun, clock: number): boolean {
  const changes = run.restorationChanges;
  return !!changes && changesThrough(changes, clock) % 2 === 1;
}

/**
 * Partition only the requested clocks. A moved run can alternate priority at
 * every letter. Each lookup skips changes before the requested range.
 */
export function splitReputCopies(
  entries: readonly HolderEntry[],
  from: number,
  to: number,
  priorities?: MovePriorities
): { readonly moved: HolderEntry[]; readonly reput: HolderEntry[] } {
  const moved: HolderEntry[] = [];
  const reput: HolderEntry[] = [];
  for (const entry of entries) {
    const { run } = entry;
    const live = priorities?.current(entry.paragraph);
    const changes = live === undefined ? run.restorationChanges : undefined;
    let start = Math.max(run.start, from);
    const end = Math.min(run.end, to);
    let at = changes ? changesThrough(changes, start) : 0;
    while (start < end) {
      let next = Math.min(end, changes?.[at] ?? end);
      let putBack: boolean | undefined = at % 2 === 1;
      if (live) {
        putBack = live.get(`${run.client}:${start}`);
        next = start + 1;
        while (next < end && live.get(`${run.client}:${next}`) === putBack) next++;
      }
      if (putBack !== undefined) {
        const target = putBack ? reput : moved;
        target.push(
          start === run.start && next === run.end
            ? entry
            : { paragraph: entry.paragraph, run: { ...run, start, end: next } }
        );
      }
      start = next;
      at++;
    }
  }
  return { moved, reput };
}
