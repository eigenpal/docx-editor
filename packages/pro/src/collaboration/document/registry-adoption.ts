/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { JoinSequences } from './join-sequences.ts';
import type * as Y from 'yjs';
import type { LogicalId } from './identity.ts';
import {
  bySurvivorEdge,
  childArrayOf,
  nodeRecordReplacedBy,
  nodeRecordTombstoned,
} from './schema.ts';

/** The most survivors one adoption walks through; a longer chain is not a document's. */
const MAX_SURVIVOR_CHAIN = 1024;

/**
 * Which children each join survivor adopts from the tombstones that name it. Derived from
 * the replicated `replacedBy` and `deleted` fields, never replicated itself.
 */
export class AdoptionIndex {
  adoptees = new Map<LogicalId, LogicalId[]>();
  private sources = new Map<LogicalId, Set<LogicalId>>();
  /** Which survivor's source set lists each tombstone. */
  private survivorOf = new Map<LogicalId, LogicalId>();

  private readonly joins = new JoinSequences();

  constructor(
    private readonly nodes: Y.Map<Y.Map<unknown>>,
    private readonly reads: {
      readonly kindOf: (id: LogicalId) => string | null;
      readonly isTombstoned: (id: LogicalId) => boolean;
      readonly startChanged?: (id: LogicalId) => void;
      readonly listersOf: (id: LogicalId) => Iterable<LogicalId>;
    }
  ) {}

  /** Read one boundary without visiting the other joins into this paragraph. */
  lastSequence(survivor: LogicalId, identity: string | null): number {
    return this.joins.last(survivor, identity);
  }

  reset(): void {
    this.joins.clear();
    this.adoptees = new Map();
    this.sources = new Map();
    this.survivorOf = new Map();
  }

  sync(removedId: LogicalId): void {
    const previous = this.survivorOf.get(removedId);
    const rec = this.nodes.get(removedId);
    const survivor = nodeRecordTombstoned(rec) ? nodeRecordReplacedBy(rec) : null;
    const hadStart = previous !== undefined && this.lastSequence(previous, null) > 0;
    const hasStart = survivor !== null && this.lastSequence(survivor, null) > 0;
    this.joins.sync(removedId, survivor, rec);
    // A changed boundary can reorder the survivor even when the source has no text.
    if (previous && hadStart && !this.lastSequence(previous, null))
      this.reads.startChanged?.(previous);
    if (survivor && !hasStart && this.lastSequence(survivor, null))
      this.reads.startChanged?.(survivor);

    // Keep every reverse edge, including empty paragraphs that may receive children
    // later. Only sources with listed or inherited children need structural adoption.
    const contributed = previous !== undefined && this.removeSource(previous, removedId);
    if (survivor) this.survivorOf.set(removedId, survivor);
    else this.survivorOf.delete(removedId);
    const contributes = survivor && this.addSource(survivor, removedId, rec);
    if (contributed && previous !== survivor) this.recompute(previous);
    if (survivor && (contributes || (contributed && previous === survivor)))
      this.recompute(survivor);
  }

  private removeSource(survivor: LogicalId, source: LogicalId): boolean {
    const sources = this.sources.get(survivor);
    if (!sources?.delete(source)) return false;
    if (!sources.size) this.sources.delete(survivor);
    return true;
  }

  private addSource(survivor: LogicalId, source: LogicalId, record: unknown): boolean {
    if (!childArrayOf(record)?.length && !this.adoptees.has(source)) return false;
    const sources = this.sources.get(survivor) ?? new Set<LogicalId>();
    sources.add(source);
    this.sources.set(survivor, sources);
    return true;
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
      const next: LogicalId | undefined = this.survivorOf.get(current);
      if (next !== undefined) {
        this.removeSource(next, current);
        this.addSource(next, current, this.nodes.get(current));
      }
      current = next;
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
