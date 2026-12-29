/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type { LogicalId } from './identity.ts';
import { nodeRecordJoinedAfter } from './schema.ts';

// A character can move to another paragraph. A start without a character belongs to
// the paragraph itself, in a separate key space from character identities.
const boundaryKey = (survivor: LogicalId, identity: string | null): string =>
  identity === null ? 'p:' + survivor : 'c:' + identity;

/** The removed paragraphs at each visible break, grouped by the original survivor. */
export type JoinBoundaries = ReadonlyMap<string | null, ReadonlySet<LogicalId>>;

interface Entry {
  readonly key: string;
  readonly survivor: LogicalId;
  readonly identity: string | null;
  readonly sequence: number;
  index: number;
}

/**
 * Each join contributes one sequence to a boundary. The writer needs the largest
 * remaining sequence after any undo. A max heap per boundary gives a constant-time
 * read and a logarithmic update, including when undo removes the largest repeatedly.
 * Entries point back to their slots so removed joins retain no history here.
 */
export class JoinSequences {
  private readonly heaps = new Map<string, Entry[]>();
  private readonly bySource = new Map<LogicalId, Entry>();
  // The left side needs its boundary before any typing arrives on the right,
  // and after an edit copies all right-hand text into the survivor.
  private readonly bySurvivor = new Map<LogicalId, Map<string | null, Set<LogicalId>>>();

  boundariesOf(id: LogicalId): JoinBoundaries | undefined {
    return this.bySurvivor.get(id);
  }

  last(survivor: LogicalId, identity: string | null): number {
    return this.heaps.get(boundaryKey(survivor, identity))?.[0]?.sequence ?? 0;
  }

  clear(): void {
    this.heaps.clear();
    this.bySource.clear();
    this.bySurvivor.clear();
  }

  sync(
    source: LogicalId,
    survivor: LogicalId | null,
    record: unknown,
    changed?: (id: LogicalId) => void
  ): void {
    const join = survivor ? nodeRecordJoinedAfter(record) : null;
    const key = survivor && join ? boundaryKey(survivor, join.identity) : undefined;
    const previous = this.bySource.get(source);
    if (previous) {
      if (
        previous.key === key &&
        previous.survivor === survivor &&
        previous.sequence === join?.sequence
      )
        return;
      this.bySource.delete(source);
      const old = this.heaps.get(previous.key)!;
      const tail = old.pop()!;
      if (!old.length) this.heaps.delete(previous.key);
      else if (tail !== previous) place(old, previous.index, tail);
    }
    if (previous?.key !== key || previous?.survivor !== survivor) {
      if (previous) this.record(previous.survivor, previous.identity, source, false, changed);
      if (survivor && join) this.record(survivor, join.identity, source, true, changed);
    }
    if (!key || !join || !survivor) return;
    const heap = this.heaps.get(key) ?? [];
    const entry = {
      key,
      survivor,
      identity: join.identity,
      sequence: join.sequence,
      index: heap.length,
    };
    this.bySource.set(source, entry);
    this.heaps.set(key, heap);
    place(heap, heap.length, entry);
  }

  private record(
    survivor: LogicalId,
    identity: string | null,
    source: LogicalId,
    add: boolean,
    changed?: (id: LogicalId) => void
  ): void {
    const boundaries = this.bySurvivor.get(survivor) ?? new Map<string | null, Set<LogicalId>>();
    const sources = boundaries.get(identity) ?? new Set<LogicalId>();
    const before = sources.size;
    if (add) sources.add(source);
    else sources.delete(source);
    if (sources.size) boundaries.set(identity, sources);
    else boundaries.delete(identity);
    if (boundaries.size) this.bySurvivor.set(survivor, boundaries);
    else this.bySurvivor.delete(survivor);
    if (!before || !sources.size) changed?.(survivor);
  }
}

/** Fill one slot. A replacement can move up or down. An append can only move up. */
function place(heap: Entry[], index: number, entry: Entry): void {
  const size = heap.length;
  while (index > 0) {
    const parent = Math.floor((index - 1) / 2);
    if (heap[parent]!.sequence >= entry.sequence) break;
    heap[index] = heap[parent]!;
    heap[index]!.index = index;
    index = parent;
  }
  while (index * 2 + 1 < size) {
    let child = index * 2 + 1;
    if (child + 1 < size && heap[child + 1]!.sequence > heap[child]!.sequence) child++;
    if (heap[child]!.sequence <= entry.sequence) break;
    heap[index] = heap[child]!;
    heap[index]!.index = index;
    index = child;
  }
  heap[index] = entry;
  entry.index = index;
}
