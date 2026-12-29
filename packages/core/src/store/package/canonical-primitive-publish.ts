// Immediate primitive-journal publication.
//
// A journal's `spliceText` and `spliceChildren` effects carry ABSOLUTE positions, diffed
// against the tree the transaction committed against. Holding one back means it can reach
// shared state that a remote update has already moved. An interior stale offset is still
// inside bounds, so validation admits it: every replica then agrees on text nobody typed, or
// tombstones a node nobody deleted. Deferral traded that for keystroke latency, and the
// latency it bought was measured to be small — see
// `openspec/changes/full-document-yjs-collaboration/local-edit-baseline.md`.
//
// So publication is synchronous. The journal reaches its listener in the same frame as the
// commit, before any transport task can deliver a remote update, and positions always match
// the base state they were diffed against.
//
// The FIFO stays. Order between two journals is load-bearing, and a listener that edits the
// store it is publishing must not have its own journal stranded.

import {
  freezeCanonicalPrimitiveJournal,
  type CanonicalPrimitiveEffect,
  type CanonicalPrimitiveJournal,
  type CanonicalClipboardMove,
  type CanonicalCutLinks,
  type CanonicalSplitCut,
} from './canonical-primitive-journal.ts';
import type { HistoryGroup } from '../store/history-group.ts';

interface PendingJournal {
  readonly store: object;
  readonly effects: CanonicalPrimitiveEffect[];
  readonly historyGroup: HistoryGroup | undefined;
  readonly outsideUndo: boolean;
  readonly splitCuts: readonly CanonicalSplitCut[];
  readonly cutLinks: CanonicalCutLinks;
  readonly clipboardMove: CanonicalClipboardMove | undefined;
  readonly newComment: boolean;
  readonly joins?: ReadonlyMap<string, string>;
}

type JournalListener = (journal: CanonicalPrimitiveJournal) => void;

/** The innermost running {@link publishStore} call of a store. */
interface Publication {
  /** The outstanding deliveries of the running journal, one for each listener. All calls share it. */
  readonly deliveries: (() => void)[];
  /** What the deliveries of this call threw. It throws the first one. */
  readonly errors: unknown[];
}

const pending: PendingJournal[] = [];
const publishing = new Map<object, Publication>();
let listenersOf: (store: object) => ReadonlySet<JournalListener> | undefined = () => undefined;

export function bindCanonicalPrimitiveJournalListeners(
  lookup: (store: object) => ReadonlySet<JournalListener> | undefined
): void {
  listenersOf = lookup;
}

/** Take the first journal of this store out of the FIFO: the ones after it stay pending. */
function takePending(store: object): PendingJournal | undefined {
  const index = pending.findIndex((item) => item.store === store);
  return index < 0 ? undefined : pending.splice(index, 1)[0];
}

/**
 * True when this store has journals that have not been frozen or notified yet.
 *
 * Publication is synchronous, so this reads false immediately after a commit.
 */
export function storeHasPendingCanonicalJournals(store: object): boolean {
  return pending.some((item) => item.store === store);
}

/** How many journals wait in the FIFO. Tests use this to watch for unbounded growth. */
export function pendingCanonicalJournalCount(store?: object): number {
  if (store === undefined) return pending.length;
  let count = 0;
  for (const item of pending) if (item.store === store) count += 1;
  return count;
}

/**
 * Publish anything still queued, in the order it was produced.
 *
 * Pass a store to drain only that document. Publication already happens at commit, so this is
 * a no-op on the ordinary path. Teardown and headless hosts keep calling it because a no-op
 * is cheaper than knowing whether the queue can be non-empty.
 */
export function flushPendingCanonicalJournals(store?: object): void {
  if (pending.length === 0) return;
  if (store !== undefined) publishStore(store);
  else for (const queued of distinctPendingStores()) publishStore(queued);
}

function distinctPendingStores(): object[] {
  const stores: object[] = [];
  for (const item of pending) if (!stores.includes(item.store)) stores.push(item.store);
  return stores;
}

/** The next delivery of this store, or undefined when every listener has every journal. */
function nextDelivery(store: object, deliveries: (() => void)[]): (() => void) | undefined {
  while (deliveries.length === 0) {
    const item = takePending(store);
    if (!item) return undefined;
    const journal = freezeCanonicalPrimitiveJournal(
      item.effects,
      item.historyGroup,
      item.outsideUndo,
      item.splitCuts,
      item.cutLinks,
      item.clipboardMove,
      item.newComment,
      item.joins
    );
    for (const listener of listenersOf(store) ?? []) {
      // One that stopped listening in the meantime gets no more.
      deliveries.push(() => listenersOf(store)?.has(listener) && listener(journal));
    }
  }
  return deliveries.shift();
}

/**
 * Deliver every journal of this store. A commit inside a listener continues where the running
 * loop is, so each listener still gets the journals in order. The loop ends because no
 * listener in the engine answers a journal with another journal: a refused journal republishes
 * shared state through the remote path, and that path records none.
 *
 * An error of one delivery goes to `errors`, and the others follow. A journal that stayed here
 * would reach its listener after shared state moved.
 */
function deliverAll(store: object, { deliveries, errors }: Publication): void {
  for (;;) {
    const deliver = nextDelivery(store, deliveries);
    if (!deliver) return;
    try {
      deliver();
    } catch (error) {
      errors.push(error);
    }
  }
}

function publishStore(store: object): void {
  const outer = publishing.get(store);
  const publication: Publication = { deliveries: outer?.deliveries ?? [], errors: [] };
  publishing.set(store, publication);
  try {
    deliverAll(store, publication);
  } finally {
    if (outer) publishing.set(store, outer);
    else publishing.delete(store);
  }
  if (publication.errors.length > 0) throw publication.errors[0];
}

/**
 * Inside a listener of this store, deliver what the other listeners still wait for, before
 * something moves the document. The commit whose journal runs throws the error of a delivery.
 */
export function deliverOutstandingJournals(store: object): void {
  const running = publishing.get(store);
  if (running) deliverAll(store, running);
}

/**
 * Publish one committed journal.
 *
 * The caller is `runObservedStoreTransaction`, after the store transaction committed and its
 * capture frame was popped. The store is therefore consistent here, and a listener may read
 * it or transact on it again. The journal of such a transaction is published before that
 * transaction returns, as any other. Re-entrancy is per store: two replicas in one process
 * relay through each other, so a second document publishes inside a listener of the first.
 */
export function publishCanonicalPrimitiveJournal(
  store: object,
  effects: CanonicalPrimitiveEffect[],
  historyGroup?: HistoryGroup,
  outsideUndo = false,
  splitCuts: readonly CanonicalSplitCut[] = [],
  cutLinks: CanonicalCutLinks = {},
  clipboardMove?: CanonicalClipboardMove,
  newComment = false,
  joins?: ReadonlyMap<string, string>
): void {
  pending.push({
    store,
    effects,
    historyGroup,
    outsideUndo,
    splitCuts,
    cutLinks,
    clipboardMove,
    newComment,
    joins,
  });
  publishStore(store);
}
