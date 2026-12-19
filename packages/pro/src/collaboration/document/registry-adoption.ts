/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type * as Y from 'yjs';
import type { LogicalId } from './identity.ts';
import {
  bySurvivorEdge,
  childArrayOf,
  nodeRecordJoinedAfter,
  nodeRecordReplacedBy,
  nodeRecordTombstoned,
} from './schema.ts';

/** The most survivors one adoption walks through; a longer chain is not a document's. */
const MAX_SURVIVOR_CHAIN = 1024;
const EMPTY: ReadonlySet<LogicalId> = new Set();

/**
 * Which children each join survivor adopts from the tombstones that name it. Derived from
 * the replicated `replacedBy` and `deleted` fields, never replicated itself.
 */
export class AdoptionIndex {
  adoptees = new Map<LogicalId, LogicalId[]>();
  private sources = new Map<LogicalId, Set<LogicalId>>();
  /** Which survivor's source set lists each tombstone. */
  private survivorOf = new Map<LogicalId, LogicalId>();

  // A character can move to another survivor. Keep the joins after it with its identity.
  private readonly after = new Map<string, Set<LogicalId>>();
  private readonly anchorOf = new Map<LogicalId, string>();

  constructor(
    private readonly nodes: Y.Map<Y.Map<unknown>>,
    private readonly reads: {
      readonly kindOf: (id: LogicalId) => string | null;
      readonly isTombstoned: (id: LogicalId) => boolean;
      readonly listersOf: (id: LogicalId) => Iterable<LogicalId>;
    }
  ) {}

  /** The earlier joins at one boundary. Only an empty destination uses the paragraph id. */
  joinsAt(survivor: LogicalId, identity: string | null): ReadonlySet<LogicalId> {
    return (identity === null ? this.sources.get(survivor) : this.after.get(identity)) ?? EMPTY;
  }

  reset(): void {
    this.after.clear();
    this.anchorOf.clear();
    this.adoptees = new Map();
    this.sources = new Map();
    this.survivorOf = new Map();
  }

  sync(removedId: LogicalId): void {
    // A tombstone lists one survivor, so the reverse index names the one source set holding
    // `removedId`; scanning every survivor made each tombstone event cost every tombstone.
    const anchor = this.anchorOf.get(removedId);
    if (anchor !== undefined) {
      this.anchorOf.delete(removedId);
      const group = this.after.get(anchor);
      group?.delete(removedId);
      if (!group?.size) this.after.delete(anchor);
    }
    const previous = this.survivorOf.get(removedId);
    if (previous !== undefined) {
      this.survivorOf.delete(removedId);
      const sources = this.sources.get(previous);
      if (sources) {
        sources.delete(removedId);
        if (sources.size === 0) this.sources.delete(previous);
      }
    }
    const rec = this.nodes.get(removedId);
    const survivor = nodeRecordReplacedBy(rec);
    // Undoing a join removes `replacedBy` too, so the former survivor must give the
    // adopted children back here; returning first left them shown in both paragraphs.
    if (previous !== undefined && previous !== survivor) this.recompute(previous);
    if (survivor === null) return;
    if (nodeRecordTombstoned(rec)) {
      const sources = this.sources.get(survivor) ?? new Set<LogicalId>();
      sources.add(removedId);
      this.sources.set(survivor, sources);
      this.survivorOf.set(removedId, survivor);
      const identity = nodeRecordJoinedAfter(rec)?.identity;
      if (identity) {
        const group = this.after.get(identity) ?? new Set<LogicalId>();
        group.add(removedId);
        this.after.set(identity, group);
        this.anchorOf.set(removedId, identity);
      }
    }
    // An un-tombstoned node keeps its `replacedBy`, and its former survivor has to give the
    // adopted children back, so the survivor recomputes in both branches.
    this.recompute(survivor);
  }

  /**
   * A survivor adopts only live children of its tombstones, so a child that is restored (an
   * undone delete) or whose record arrives after its listing changes what the survivor shows.
   * The event names the child, not the survivor, so the survivor is found from the child.
   */
  recomputeListerSurvivors(id: LogicalId): void {
    for (const lister of this.reads.listersOf(id)) {
      const survivor = this.survivorOf.get(lister);
      if (survivor !== undefined) this.recompute(survivor);
    }
  }

  private isContentWitness(id: LogicalId): boolean {
    const kind = this.reads.kindOf(id);
    return kind !== null && !kind.endsWith('Properties');
  }

  private recompute(survivorId: LogicalId): void {
    // Survivors chain: a cell merged into another can itself be merged away later, and a
    // child a peer added to the first one has to show where the last one went. Each survivor
    // on the chain recomputes in turn. Every value here is remote input, so the walk stops at
    // a cycle and after a bounded number of links.
    const visiting = new Set<LogicalId>();
    let current: LogicalId | undefined = survivorId;
    while (current !== undefined && !visiting.has(current) && visiting.size < MAX_SURVIVOR_CHAIN) {
      visiting.add(current);
      this.recomputeOne(current);
      // A survivor that is a tombstone itself passes what it adopts on to its own survivor.
      current = this.survivorOf.get(current);
    }
  }

  private recomputeOne(survivorId: LogicalId): void {
    const extras: LogicalId[] = [];
    const seen = new Set<LogicalId>();
    const sources = bySurvivorEdge(this.nodes, this.sources.get(survivorId));
    for (const tombstoneId of sources) {
      const rec = this.nodes.get(tombstoneId);
      if (!rec) continue;
      // What the tombstone listed, then what it adopted as a survivor itself.
      const listed = childArrayOf(rec)?.toArray() ?? [];
      for (const childId of [...listed, ...(this.adoptees.get(tombstoneId) ?? [])]) {
        if (seen.has(childId)) continue;
        if (this.reads.isTombstoned(childId) || !this.nodes.has(childId)) continue;
        // A join drops the removed paragraph's `w:pPr`. Adopting that property node onto the
        // survivor produced two `paragraphProperties` children, which `known-node-invariant`
        // refused, so the receiving replica never installed the joined tree.
        if (!this.isContentWitness(childId)) continue;
        seen.add(childId);
        extras.push(childId);
      }
    }
    if (extras.length > 0) this.adoptees.set(survivorId, extras);
    else this.adoptees.delete(survivorId);
  }
}
