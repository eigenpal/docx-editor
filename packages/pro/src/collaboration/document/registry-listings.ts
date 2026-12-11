/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type * as Y from 'yjs';
import type { LogicalId } from './identity.ts';
import { sameChildOrder } from './registry-node-reads.ts';

/** Which parents list each child, and the child order each parent last listed. */
export interface ChildListings {
  readonly listings: Map<LogicalId, Set<LogicalId>>;
  readonly childrenSnapshot: Map<LogicalId, readonly LogicalId[]>;
}

/**
 * The parents a registry listed each id under before Yjs delivered the events of that write.
 * Listings learn of those insertions only from the events, so an unlink reads both, and no
 * other child array can hold the id. Scanning every record for each tombstoned node made a
 * whole-document delete cost the size of the document per node.
 *
 * The notes clear after ALL queued transactions, not after one event batch: a transaction
 * opened during another one's cleanup delivers its events later, and its notes must survive
 * the earlier batch.
 */
export class PendingListings {
  private readonly parents = new Map<LogicalId, Set<LogicalId>>();
  private readonly clearAll = () => this.clear();
  private doc: Y.Doc | null = null;

  attach(doc: Y.Doc): void {
    this.doc = doc;
    doc.on('afterAllTransactions', this.clearAll);
  }

  detach(): void {
    this.doc?.off('afterAllTransactions', this.clearAll);
    this.doc = null;
  }

  note(childId: LogicalId, parentId: LogicalId): void {
    const listed = this.parents.get(childId);
    if (listed) listed.add(parentId);
    else this.parents.set(childId, new Set([parentId]));
  }

  /** The parents `listings` names for `childId`, plus the ones noted since the last events. */
  parentsOf(listings: ReadonlyMap<LogicalId, ReadonlySet<LogicalId>>, childId: LogicalId) {
    const all = new Set(listings.get(childId) ?? []);
    for (const parentId of this.parents.get(childId) ?? []) all.add(parentId);
    return all;
  }

  /** Every queued event arrived, so `listings` now holds every noted insertion. */
  clear(): void {
    this.parents.clear();
  }
}

export function addListing(index: ChildListings, childId: LogicalId, parentId: LogicalId): void {
  const listed = index.listings.get(childId) ?? new Set<LogicalId>();
  listed.add(parentId);
  index.listings.set(childId, listed);
}

function removeListing(index: ChildListings, childId: LogicalId, parentId: LogicalId): void {
  const listed = index.listings.get(childId);
  if (!listed) return;
  listed.delete(parentId);
  if (listed.size === 0) index.listings.delete(childId);
}

/**
 * Bring one parent's listings in line with its child array, and return the children whose
 * listing moved.
 */
export function syncChildListings(
  index: ChildListings,
  parentId: LogicalId,
  next: readonly LogicalId[]
): LogicalId[] {
  const prev = index.childrenSnapshot.get(parentId) ?? [];
  // The top-level node map reports a whole record as one key change, so this runs for every
  // node a journal writes, whether or not that node's children moved. An unchanged listing
  // has nothing to say and no snapshot to replace.
  if (sameChildOrder(prev, next)) return [];
  // Membership by set, not by scan. The body root lists every block in the document, and a
  // journal now publishes on the commit that produces it, so this sits on the keystroke
  // path: a scan per child cost ~640,000 comparisons to append one block to a list of 800.
  const nextSet = new Set(next);
  const prevSet = new Set(prev);
  const affected: LogicalId[] = [];
  for (const childId of prev) {
    if (nextSet.has(childId)) continue;
    removeListing(index, childId, parentId);
    affected.push(childId);
  }
  for (const childId of next) {
    // A child the snapshot already listed here is already in `listings`, because the two
    // only ever move together. Re-adding it cost three map operations per sibling, so
    // appending one block to a list of 800 rewrote all 800 listings to change one.
    if (prevSet.has(childId)) continue;
    addListing(index, childId, parentId);
    affected.push(childId);
  }
  index.childrenSnapshot.set(parentId, next);
  return affected;
}

/**
 * Delete each of `childIds` from a child array as many times as it is given, newest
 * occurrence first, so the delete stays item-level: an id a peer inserted concurrently is a
 * different Yjs item and keeps its place.
 */
export function unlistChildIds(
  children: Y.Array<LogicalId> | null | undefined,
  childIds: readonly LogicalId[]
): void {
  if (!children || childIds.length === 0) return;
  const remaining = new Map<LogicalId, number>();
  for (const childId of childIds) remaining.set(childId, (remaining.get(childId) ?? 0) + 1);
  for (let index = children.length - 1; index >= 0; index -= 1) {
    const value = children.get(index);
    const left = remaining.get(value) ?? 0;
    if (left === 0) continue;
    remaining.set(value, left - 1);
    children.delete(index, 1);
  }
}
