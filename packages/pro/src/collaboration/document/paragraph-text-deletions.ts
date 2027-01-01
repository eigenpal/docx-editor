/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Characters a participant deleted, by identity, so a copy of them that a peer made at the
 * same time stays deleted too.
 *
 * A move deletes characters and writes copies of them, and a deletion only deletes. Yjs does
 * not record who deleted an item, so a peer's concurrent move of deleted text left a copy that
 * showed again, and so did a peer's undo that put a deleted paragraph back. A write therefore
 * records the identities it deletes and does not copy, and every replica hides every copy of
 * them. The record is part of the deleting step: the undo of that step withdraws it, and only
 * that undo does.
 *
 * Every value is written by a peer. A key or value that does not parse is ignored, and a key
 * counts only from the client it names, as every writer keys its own.
 */
import * as Y from 'yjs';
import { changedKeysOf, itemsIn, mapEntry } from './yjs-items.ts';
import { parseClientClock } from './identity.ts';

/** The shared map of the deletions, at the document root. */
export const TEXT_DELETIONS_KEY = 'dx:td';

const KEY = /^d(\d{1,16}):(\d{1,16})$/;
const RUN = /^(\d{1,16}):(\d{1,16}):(\d{1,16})$/;

/** The most runs one record holds; a longer deletion writes several records. */
const MAX_DELETION_RUNS = 4096;

/** The longest run of one record, as for marks: no insert of paragraph text is longer. */
const MAX_RUN_LENGTH = 1 << 20;

/** Identities `from` up to `to` of one client. */
export interface DeletedRun {
  readonly client: number;
  readonly from: number;
  readonly to: number;
}

function safe(value: string): number | null {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

/** The runs a key and value record, with the client that wrote them, or null. */
function recordOf(
  key: string,
  value: unknown
): { readonly client: number; readonly runs: readonly DeletedRun[] } | null {
  const parsed = KEY.exec(key);
  if (!parsed || typeof value !== 'string') return null;
  const client = safe(parsed[1]!);
  if (client === null) return null;
  const runs: DeletedRun[] = [];
  for (const part of value.split(';')) {
    if (runs.length >= MAX_DELETION_RUNS) return null;
    const run = RUN.exec(part);
    if (!run) return null;
    const runClient = safe(run[1]!);
    const from = safe(run[2]!);
    const length = safe(run[3]!);
    if (runClient === null || from === null || length === null) return null;
    if (length < 1 || length > MAX_RUN_LENGTH) return null;
    runs.push({ client: runClient, from, to: from + length });
  }
  return runs.length === 0 ? null : { client, runs };
}

/** Sorted, disjoint ranges of one client's identities, merged as they are added. */
export class Coverage {
  private readonly starts: number[] = [];
  private readonly ends: number[] = [];

  /** The coverage of many ranges at once: sorted and merged, never inserted one by one. */
  static of(ranges: readonly { readonly from: number; readonly to: number }[]): Coverage {
    const coverage = new Coverage();
    const sorted = [...ranges].sort((left, right) => left.from - right.from);
    for (const { from, to } of sorted) {
      const last = coverage.ends.length - 1;
      if (last >= 0 && from <= coverage.ends[last]!) {
        coverage.ends[last] = Math.max(coverage.ends[last]!, to);
      } else {
        coverage.starts.push(from);
        coverage.ends.push(to);
      }
    }
    return coverage;
  }

  add(from: number, to: number): void {
    // The ranges this one touches merge into one.
    let low = 0;
    let high = this.starts.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.ends[middle]! < from) low = middle + 1;
      else high = middle;
    }
    let end = low;
    let start = from;
    let stop = to;
    while (end < this.starts.length && this.starts[end]! <= to) {
      start = Math.min(start, this.starts[end]!);
      stop = Math.max(stop, this.ends[end]!);
      end += 1;
    }
    this.starts.splice(low, end - low, start);
    this.ends.splice(low, end - low, stop);
  }

  /** The whole interval [clock, until) must fit in one merged range. */
  has(clock: number, until = clock + 1): boolean {
    let low = 0;
    let high = this.starts.length - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      if (this.starts[middle]! > clock) high = middle - 1;
      else if (this.ends[middle]! <= clock) low = middle + 1;
      else return until <= this.ends[middle]!;
    }
    return false;
  }
}

/**
 * The text this history step deliberately removed. Undo withdraws its
 * records from the map. Redo can reapply exactly those records, even
 * when another participant restored a character under a new item ID.
 * Read only the withdrawn ranges. Never expand a range into characters.
 */
export function withdrawnText(
  doc: Y.Doc,
  deletions: unknown,
  detached: readonly DeletedRun[] = []
): (client: number, from: number, to?: number) => boolean {
  const map = doc.share.get(TEXT_DELETIONS_KEY);
  const groups = new Map<number, DeletedRun[]>();
  function include(range: DeletedRun): void {
    let ranges = groups.get(range.client);
    if (!ranges) groups.set(range.client, (ranges = []));
    ranges.push(range);
  }
  for (const range of detached) include(range);
  for (const { item } of itemsIn(doc, deletions)) {
    if (!map || item.parent !== map || !item.parentSub || !item.deleted || item.length !== 1)
      continue;
    const record = recordOf(item.parentSub, item.content.getContent()[0]);
    if (!record || record.client !== item.id.client) continue;
    for (const range of record.runs) include(range);
  }
  const coverage = new Map<number, Coverage>();
  for (const [client, runs] of groups) coverage.set(client, Coverage.of(runs));
  return (client, from, to) => coverage.get(client)?.has(from, to) === true;
}

/** A run of the record `key`. `reach` is the last end of this run and of all before it. */
interface NamedRun {
  readonly key: string;
  readonly from: number;
  readonly to: number;
  readonly reach: number;
}

/** The deletions of one document, indexed for lookup by any identity. */
export class TextDeletions {
  private readonly byKey = new Map<string, readonly DeletedRun[]>();
  /** The keys whose runs name each client's identities. */
  private readonly keysByClient = new Map<number, Set<string>>();
  /** Deleted characters, by the client of their identity. */
  private readonly characters = new Map<number, Coverage>();
  /** Clients whose coverage a withdrawn or rewritten record changed, indexed on next read. */
  private readonly stale = new Set<number>();
  /** The runs that name each client, in the order of `from`, read when `recordsOf` asks. */
  private readonly namedRuns = new Map<number, readonly NamedRun[]>();
  private readonly listeners = new Set<(runs: readonly DeletedRun[]) => void>();

  constructor(
    private readonly doc: Y.Doc,
    private readonly map: Y.Map<string>
  ) {
    map.forEach((value, key) => this.refresh(key, value));
  }

  /** Hear the identities a transaction recorded or withdrew. Returns the unsubscribe. */
  subscribe(listener: (runs: readonly DeletedRun[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Whether deleted identities cover every clock in [clock, until). */
  isDeleted(client: number, clock: number, until = clock + 1): boolean {
    if (this.stale.has(client)) {
      this.stale.delete(client);
      this.reindex(client);
    }
    return this.characters.get(client)?.has(clock, until) ?? false;
  }

  /** The keys of the records that delete the identity `client:clock`. */
  recordsOf(client: number, clock: number): string[] {
    let named = this.namedRuns.get(client);
    if (!named) this.namedRuns.set(client, (named = this.readNamedRuns(client)));
    let low = 0;
    let high = named.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (named[middle]!.from <= clock) low = middle + 1;
      else high = middle;
    }
    const keys = new Set<string>();
    for (let at = low - 1; at >= 0 && named[at]!.reach > clock; at -= 1)
      if (named[at]!.to > clock) keys.add(named[at]!.key);
    return [...keys];
  }

  /** The participants whose records delete the identity `client:clock`. */
  deletersOf(client: number, clock: number): Set<number> {
    return new Set(this.recordsOf(client, clock).map((key) => Number(KEY.exec(key)![1])));
  }

  /** Record deleted identities, as runs, in this replica's own records. Returns their keys. */
  record(runs: readonly DeletedRun[]): string[] {
    const keys: string[] = [];
    for (let at = 0; at < runs.length; at += MAX_DELETION_RUNS) {
      const value = runs
        .slice(at, at + MAX_DELETION_RUNS)
        .map((run) => `${run.client}:${run.from}:${run.to - run.from}`)
        .join(';');
      // Keyed by this client's clock before the write, which the write itself then takes, so
      // every record of this client has a key of its own.
      const key = `d${this.doc.clientID}:${Y.getState(this.doc.store, this.doc.clientID)}`;
      this.map.set(key, value);
      this.refresh(key, value);
      keys.push(key);
    }
    return keys;
  }

  /** Withdraw records this replica wrote, by key. Another client's key is left alone. */
  withdraw(keys: readonly string[]): void {
    const own = `d${this.doc.clientID}:`;
    for (const key of keys) {
      if (!key.startsWith(own) || !this.map.has(key)) continue;
      // The transaction's observer reads the key again and tells listeners what it withdrew.
      this.map.delete(key);
    }
  }

  /**
   * Take identities out of records this replica wrote, by key: a paste of a cut copies them,
   * and the copies must show (`paragraph-text-cut-moves.ts`). A record that keeps no run is
   * withdrawn. An undo of the step that calls this puts the records back as they were.
   */
  release(keys: readonly string[], released: ReadonlySet<string>): void {
    const own = `d${this.doc.clientID}:`;
    for (const key of keys) {
      const runs = key.startsWith(own) && this.map.has(key) ? this.byKey.get(key) : undefined;
      if (!runs) continue;
      const kept: DeletedRun[] = [];
      for (const run of runs) {
        let from = run.from;
        for (let clock = run.from; clock < run.to; clock += 1) {
          if (!released.has(`${run.client}:${clock}`)) continue;
          if (clock > from) kept.push({ client: run.client, from, to: clock });
          from = clock + 1;
        }
        if (from < run.to) kept.push({ client: run.client, from, to: run.to });
      }
      const same = (run: DeletedRun, at: number): boolean =>
        run.from === runs[at]!.from && run.to === runs[at]!.to;
      // Unchanged, or too many runs for one record: the record stays as it is.
      if ((kept.length === runs.length && kept.every(same)) || kept.length > MAX_DELETION_RUNS)
        continue;
      if (kept.length === 0) {
        // The transaction's observer reads the key again and tells listeners.
        this.map.delete(key);
        continue;
      }
      const value = kept.map((run) => `${run.client}:${run.from}:${run.to - run.from}`).join(';');
      this.map.set(key, value);
      this.refresh(key, value);
    }
  }

  /** Read the keys a transaction changed again. Tells listeners what they record, and returns it. */
  refreshKeys(keys: Iterable<string | null>): readonly DeletedRun[] {
    const changed: DeletedRun[] = [];
    for (const key of keys) {
      if (key === null) continue;
      const before = this.byKey.get(key) ?? [];
      this.refresh(key, this.map.get(key));
      const after = this.byKey.get(key) ?? [];
      for (const run of before) changed.push(run);
      for (const run of after) changed.push(run);
    }
    if (changed.length > 0) for (const listener of this.listeners) listener(changed);
    return changed;
  }

  private refresh(key: string, value: unknown): void {
    const previous = this.byKey.get(key);
    this.byKey.delete(key);
    const parsed = recordOf(key, value);
    const entry = parsed ? mapEntry(this.map, key) : undefined;
    const valid = parsed !== null && (!entry || entry.id.client === parsed.client);
    if (valid) this.byKey.set(key, parsed.runs);
    if (previous) {
      // An undo withdraws a record. The clients it named are indexed again from the records
      // that remain, and only those, once, when one of them is next read: a step that
      // withdraws many records costs the records of those clients once.
      const clients = new Set(previous.map((run) => run.client));
      for (const client of clients) {
        this.keysByClient.get(client)?.delete(key);
        this.namedRuns.delete(client);
      }
      if (valid) this.list(key, parsed.runs);
      for (const run of valid ? parsed.runs : []) clients.add(run.client);
      for (const client of clients) this.stale.add(client);
    } else if (valid) {
      this.list(key, parsed.runs);
      for (const run of parsed.runs) {
        // A stale client is indexed whole on its next read, this record with it.
        if (this.stale.has(run.client)) continue;
        let coverage = this.characters.get(run.client);
        if (!coverage) this.characters.set(run.client, (coverage = new Coverage()));
        coverage.add(run.from, run.to);
      }
    }
  }

  private list(key: string, runs: readonly DeletedRun[]): void {
    for (const run of runs) {
      let keys = this.keysByClient.get(run.client);
      if (!keys) this.keysByClient.set(run.client, (keys = new Set()));
      keys.add(key);
      this.namedRuns.delete(run.client);
    }
  }

  private readNamedRuns(client: number): readonly NamedRun[] {
    const found: { key: string; from: number; to: number; reach: number }[] = [];
    for (const key of this.keysByClient.get(client) ?? [])
      for (const { client: named, from, to } of this.byKey.get(key) ?? [])
        if (named === client) found.push({ key, from, to, reach: to });
    found.sort((left, right) => left.from - right.from);
    for (let at = 1; at < found.length; at += 1)
      found[at]!.reach = Math.max(found[at]!.to, found[at - 1]!.reach);
    return found;
  }

  private reindex(client: number): void {
    const keys = this.keysByClient.get(client);
    if (!keys || keys.size === 0) {
      this.keysByClient.delete(client);
      this.characters.delete(client);
      return;
    }
    const ranges: DeletedRun[] = [];
    for (const key of keys) {
      for (const run of this.byKey.get(key) ?? []) if (run.client === client) ranges.push(run);
    }
    this.characters.set(client, Coverage.of(ranges));
  }
}

const deletionsByDoc = new WeakMap<Y.Doc, TextDeletions>();
const changedRuns = new WeakMap<Y.Transaction, readonly DeletedRun[]>();

/** The identities that a finished transaction recorded or withdrew. */
export const deletionsChangedIn = (transaction: Y.Transaction): readonly DeletedRun[] =>
  changedRuns.get(transaction) ?? [];

/**
 * The deletions of a document. The index reads each changed key before any observer of the
 * transaction runs, so an observer that reads identities never sees a stale record.
 */
export function textDeletionsOf(doc: Y.Doc): TextDeletions {
  let deletions = deletionsByDoc.get(doc);
  if (deletions) return deletions;
  const map = doc.getMap<string>(TEXT_DELETIONS_KEY);
  const created = new TextDeletions(doc, map);
  doc.on('beforeObserverCalls', (transaction: Y.Transaction) => {
    const keys = changedKeysOf(transaction, map);
    if (keys) changedRuns.set(transaction, created.refreshKeys(keys));
  });
  deletionsByDoc.set(doc, created);
  deletions = created;
  return deletions;
}

/** Identities as runs of consecutive clocks, sorted by client and clock. */
export function deletedRunsOf(identities: readonly string[]): DeletedRun[] {
  const parsed = identities
    .flatMap((identity) => parseClientClock(identity) ?? [])
    .sort((left, right) => left.client - right.client || left.clock - right.clock);
  const runs: { client: number; from: number; to: number }[] = [];
  for (const { client, clock } of parsed) {
    const last = runs[runs.length - 1];
    if (last && last.client === client && clock <= last.to) {
      last.to = Math.max(last.to, clock + 1);
    } else {
      runs.push({ client, from: clock, to: clock + 1 });
    }
  }
  return runs;
}
