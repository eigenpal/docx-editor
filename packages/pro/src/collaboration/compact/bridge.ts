/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * A compact room, and the document a session or a reader works on.
 *
 * The host's Yjs document is the shared room. It holds the room's metadata and media, one
 * compressed baseline with every record of the seed, and the records somebody edited since.
 * The session works on a private document that holds every record, so nothing above this file
 * knows about baselines. The bridge carries changes between the two. It adds a group of
 * baseline records to the room with the first change that names one of them.
 *
 * Listeners of a host run when the room changes, and they can edit or end the session. So the
 * room gets what the session wrote only when the session's document is complete, all of it as
 * one change, and no edit has to wait until an earlier one arrived.
 *
 * The private document never holds more of the room than the room has applied. An update that
 * waits for a missing one waits in the room, and the session reads that from there.
 *
 * The private document stays empty until the room is complete. An incomplete room can hold what
 * an earlier seed left when it stopped, and a new seed must not build on that: only this
 * session could then read it.
 *
 * A session refuses a room of another format before it reads one record.
 */
import * as Y from 'yjs';
import { CollaborationSchemaError } from '../errors.ts';
import { BOOTSTRAP_ORIGIN, PACKAGE_META_KEY, packageVersionFailure } from '../document/schema.ts';
import {
  awaitingUpdates,
  keepFormattingMarkers,
  mapEntry,
  readWaitingFrom,
} from '../document/yjs-items.ts';
import { SHARED_BLOBS_KEY } from '../shared-blob-store.ts';
import { BaselineError } from './bytes.ts';
import { packBaseline, unpackBaseline } from './baseline.ts';
import { holdsBaselineGroup } from './group-check.ts';
import {
  RoomChange,
  baselineWriterOf,
  isBaselineClient,
  sessionClientOf,
  structsOf,
  type ClockRange,
  type MapId,
  type SeedLayout,
} from './layout.ts';
import { expectSeed, takeSeed } from './seed-groups.ts';

/** Short, as every root name of the room's records. */
export const PACKAGE_BASELINE_KEY = 'dx:z';
const BASELINE_FIELD = 'v1';

/** The deletions of a transaction or of a whole document. */
type Deletions = Pick<Y.Transaction['deleteSet'], 'clients'>;

const bridges = new WeakMap<Y.Doc, RoomBridge>();
const failures = new WeakMap<Y.Doc, CollaborationSchemaError>();

/** The shared room behind a session's document, or `document` itself without a bridge. */
export const sharedRoomOf = (document: Y.Doc): Y.Doc => bridges.get(document)?.room ?? document;

/**
 * Until a remote update reaches the session, a w:t offset (CT_Text,
 * ECMA-376 Part 1 §17.3.3.31) can point at a different character.
 */
export const pendingRoomEdit = (document: Y.Doc): Y.Transaction | 'wait' | null =>
  bridges.get(document)?.receivingPeer() ?? null;

export const publishingRoomChange = (document: Y.Doc): boolean =>
  bridges.get(document)?.publishing ?? false;

export const recoverHistory = (document: Y.Doc): void => bridges.get(document)?.recoverHistory();

/** The clock at which a session's next change starts, under the ID that change writes with. */
export function nextClockOf(document: Y.Doc): number {
  bridges.get(document)?.settleWriter();
  return Y.getState(document.store, document.clientID);
}

/**
 * From now on the session says when the room gets its changes, with `sendChanges`. Its document
 * gets no change of the room while `busy` returns true: the session has an edit that is not in
 * its document yet, and its positions are those of the document as it is. `catchUp` ends that.
 * `afterEdit` calls its listener when the session has no such edit any more.
 */
export const bindSession = (
  document: Y.Doc,
  busy: () => boolean,
  afterEdit: (listener: () => void) => void
): void => bridges.get(document)?.bind(busy, afterEdit);

/** Give the room what the session's document has and the room does not. */
export const sendChanges = (document: Y.Doc): void => bridges.get(document)?.sendChanges();

/** Give the session's document what the room received in the meantime. */
export const catchUp = (document: Y.Doc): void => bridges.get(document)?.catchUp();

/**
 * The metadata of the shared room. A host can change it inside a transaction of its own, which
 * reaches the session's document only at its end.
 */
export const sharedMetaOf = (document: Y.Doc): Y.Map<unknown> =>
  sharedRoomOf(document).getMap(PACKAGE_META_KEY);

/** Why the room behind a session's document cannot be read, or null. */
export const roomFailure = (document: Y.Doc): CollaborationSchemaError | null =>
  failures.get(document) ?? null;

/** The item that holds the baseline of a room, also a deleted one. */
function baselineEntry(room: Y.Doc): Y.Item | undefined {
  return room.share.has(PACKAGE_BASELINE_KEY)
    ? mapEntry(room.getMap(PACKAGE_BASELINE_KEY), BASELINE_FIELD)
    : undefined;
}

/** Whether a room holds items that only a reader of its baseline can place. */
function holdsBaselineItems(room: Y.Doc): boolean {
  for (const client of room.store.clients.keys()) if (isBaselineClient(client)) return true;
  return false;
}

const identity: MapId = (id) => id;

/** The client IDs that open bridges on a room write with. */
const writers = new WeakMap<Y.Doc, Set<number>>();

function writersOf(room: Y.Doc): Set<number> {
  let taken = writers.get(room);
  if (!taken) writers.set(room, (taken = new Set()));
  return taken;
}

/** Documents with an error that waits for the last event of their transactions. */
const failing = new WeakSet<Y.Doc>();

/**
 * Run `step` inside a Yjs event. The first error leaves the document's transaction, and only
 * after its last event: Yjs stops reporting changes for good when an earlier one throws.
 */
function throwAfterEvents(document: Y.Doc, step: () => void): void {
  try {
    step();
  } catch (error) {
    if (failing.has(document)) return;
    failing.add(document);
    document.once('afterAllTransactions', () => {
      failing.delete(document);
      throw error;
    });
  }
}

export class RoomBridge {
  /** The private document with every record. */
  readonly document: Y.Doc;
  private layout: SeedLayout | null = null;
  /** Whether the private document has what the room holds. */
  private reading = false;
  /** Room transactions the session's document has: its own, and those already carried over. */
  private readonly carried = new WeakSet<Y.Transaction>();
  /** Room transactions of the session that can hold changes of other participants too. */
  private readonly completing = new WeakSet<Y.Transaction>();
  /** Session transactions that came from the room. */
  private readonly received = new WeakSet<Y.Transaction>();
  private readonly stopKeepingMarkers: readonly (() => void)[];
  private writer = 0;
  /** The clock up to which the room has what the session wrote, for each ID it wrote with. */
  private readonly delivered = new Map<number, number>();
  /** What the room received since the session's document waits for the session. */
  private missed: { from: ReadonlyMap<number, number>; deletes: Deletions } | null = null;
  /** Transactions of the session that the room does not have. */
  private unsent: readonly Y.Transaction[] = [];
  private busy = (): boolean => false;
  private afterEdit = (_listener: () => void): void => {};
  private closed = false;
  private sending = 0;
  private latestPeer: Y.Transaction | null = null;

  constructor(readonly room: Y.Doc) {
    this.document = new Y.Doc({ gc: room.gc, gcFilter: room.gcFilter });
    this.stopKeepingMarkers = [room, this.document].map(keepFormattingMarkers);
    bridges.set(this.document, this);
    readWaitingFrom(this.document, room, identity);
    this.receiveAll();
    this.takeWriter();
    expectSeed(this.document);
    room.on('beforeTransaction', this.notePeer);
    room.on('afterTransaction', this.onRoom);
    room.on('afterTransactionCleanup', this.onRoomCleanup);
    this.document.on('beforeTransaction', this.settleWriter);
    this.document.on('afterTransactionCleanup', this.onDocument);
    this.document.on('afterAllTransactions', this.sendChanges);
  }

  bind(busy: () => boolean, afterEdit: (listener: () => void) => void): void {
    this.busy = busy;
    this.afterEdit = afterEdit;
    this.document.off('afterAllTransactions', this.sendChanges);
  }

  /** Write with an ID that no other session of the room has. */
  private takeWriter(): void {
    const { room, document } = this;
    const taken = writersOf(room);
    taken.delete(this.writer);
    this.writer = sessionClientOf(
      room.clientID,
      (client) => taken.has(client) || room.store.clients.has(client)
    );
    taken.add(this.writer);
    this.delivered.set(this.writer, 0);
    document.clientID = this.writer;
  }

  /**
   * Take another ID when somebody else wrote with the session's: Yjs drops an item whose ID the
   * room has. The session's document learns of it only when a host's transaction ends, and a
   * host can edit before that. Yjs can also replace the ID, with one of a host's.
   */
  readonly settleWriter = (): void => {
    const { room, document, writer } = this;
    const used = Y.getState(room.store, writer) > Y.getState(document.store, writer);
    if (used || document.clientID !== writer) this.takeWriter();
  };

  /** Release the private document, and leave the room as it is. */
  close(): void {
    if (this.closed) return;
    // Yjs still calls the listeners of an event that is being reported.
    this.closed = true;
    writersOf(this.room).delete(this.writer);
    for (const stop of this.stopKeepingMarkers) stop();
    this.room.off('beforeTransaction', this.notePeer);
    this.room.off('afterTransaction', this.onRoom);
    this.room.off('afterTransactionCleanup', this.onRoomCleanup);
    this.document.off('beforeTransaction', this.settleWriter);
    this.document.off('afterTransactionCleanup', this.onDocument);
    this.document.off('afterAllTransactions', this.sendChanges);
    this.missed = null;
    this.unsent = [];
    this.document.destroy();
  }

  // --- from the room to the session ---------------------------------------------------------

  private readonly notePeer = (tx: Y.Transaction): void => {
    if (!tx.local) this.latestPeer = tx;
  };

  get publishing(): boolean {
    return this.sending > 0;
  }

  // A listener can prevent cleanup of an undo repair. Include the
  // deletion set as well as its inserted records in the room update.
  recoverHistory(): void {
    for (const tx of this.document._transactionCleanups) {
      if (!this.unsent.includes(tx)) this.onDocument(tx);
    }
  }

  receivingPeer(): Y.Transaction | 'wait' | null {
    // When the session sends a change, nested edits still use the same
    // private records as the visible view. The bridge merges replies later.
    if (this.sending) return null;
    const active = this.room._transaction;
    const queued = this.room._transactionCleanups.at(-1);
    const tx = active ?? this.latestPeer ?? queued;
    if (this.missed) return 'wait';
    if (!tx || tx.local || this.carried.has(tx)) return null;
    // A provider can update its own root map without changing the document.
    if (tx.changed.size === 1) {
      const type = tx.changed.keys().next().value;
      if (type && !type.parent) {
        const name = Y.findRootTypeKey(type);
        if (!name.startsWith('dx:') && !name.startsWith('docx-')) return null;
      }
    }
    // A listener can check an independent paragraph only when exactly one
    // complete peer transaction waits behind the one we are installing.
    const queue = this.room._transactionCleanups;
    return !active && queue.length === 2 && queue[1] === tx && this.carried.has(queue[0]!)
      ? tx
      : 'wait';
  }

  private readonly onRoom = (transaction: Y.Transaction): void => {
    if (transaction === this.latestPeer) this.latestPeer = null;
    if (this.closed || this.carried.has(transaction)) return;
    this.carried.add(transaction);
    const { beforeState, deleteSet } = transaction;
    if (!this.missed && !this.busy()) {
      // Under the origin of the session's own change, an undo would take back what others wrote.
      const origin = this.completing.has(transaction) ? null : transaction.origin;
      return this.receive(origin, beforeState, deleteSet);
    }
    if (this.missed) {
      addDeletions(this.missed.deletes, deleteSet);
    } else {
      this.missed = { from: beforeState, deletes: { clients: new Map(deleteSet.clients) } };
      // The session's step can end with an error, and the editor's transaction with no change.
      // Then nothing else says that it ended.
      this.afterEdit(() => this.catchUp());
    }
    this.catchUp();
  };

  catchUp(): void {
    if (this.missed && !this.busy()) this.receiveMissed();
  }

  private receiveMissed(): void {
    const { missed } = this;
    this.missed = null;
    if (missed) this.receive(null, missed.from, missed.deletes);
  }

  /** A host's `afterTransaction` listener that throws keeps the event from the ones after it. */
  private readonly onRoomCleanup = (transaction: Y.Transaction): void => {
    if (!this.carried.has(transaction)) throwAfterEvents(this.room, () => this.onRoom(transaction));
  };

  /** Receive what the private document does not have of the room. */
  private receiveAll(): void {
    const { layout } = this;
    const { store } = this.document;
    const known = new Map<number, number>();
    for (const client of store.clients.keys()) {
      // The room has the records of the seed under the IDs of their groups.
      if (client !== layout?.seed) known.set(client, Y.getState(store, client));
    }
    this.receive(null, known, Y.createDeleteSetFromStructStore(this.room.store));
  }

  private receive(origin: unknown, from: ReadonlyMap<number, number>, deletes: Deletions): void {
    Y.transact(
      this.document,
      (transaction) => {
        this.received.add(transaction);
        try {
          if (!this.reading && this.startsReading()) return this.receiveAll();
          if (this.reading && !failures.has(this.document)) this.read(from, deletes);
        } catch (error) {
          this.fail(error);
        }
      },
      origin,
      false
    );
  }

  private read(from: ReadonlyMap<number, number>, deletes: Deletions): void {
    this.refuseOtherFormat();
    const change = this.changeFrom(from, deletes);
    if (!change) throw new BaselineError('group');
    if (!change.empty) this.apply(change);
    this.refuseOtherBaseline();
  }

  private apply(change: RoomChange): void {
    const { store } = this.document;
    const stateOf = (client: number): number => Y.getState(store, client);
    const complete = [...this.delivered].filter(([client, clock]) => stateOf(client) === clock);
    Y.applyUpdate(this.document, change.update());
    // Somebody else can write under an ID that the session wrote with before.
    for (const [client] of complete) this.delivered.set(client, stateOf(client));
  }

  /** Read the baseline once the room is complete. Returns whether this call did. */
  private startsReading(): boolean {
    // The session's own seed reads the room once the room has all of it.
    if (this.layout || failures.has(this.document)) return false;
    const { room } = this;
    if (room.getMap(PACKAGE_META_KEY).get('initialized') !== true) return false;
    this.refuseOtherFormat();
    const entry = baselineEntry(room);
    if (entry) {
      if (entry.deleted) throw new BaselineError('deleted');
      const baseline = room.getMap(PACKAGE_BASELINE_KEY).get(BASELINE_FIELD);
      if (!(baseline instanceof Uint8Array)) throw new BaselineError('type');
      this.use(unpackBaseline(baseline, this.document));
    } else if (holdsBaselineItems(room)) {
      // A seed sends its baseline and that field together.
      throw new BaselineError('missing');
    }
    this.reading = true;
    return true;
  }

  /** Another format can hold its baseline in another way, or have none. */
  private refuseOtherFormat(): void {
    const failure = packageVersionFailure(this.room.getMap(PACKAGE_META_KEY));
    if (failure) throw new CollaborationSchemaError(failure.code, failure.detail);
  }

  private use(layout: SeedLayout): void {
    this.layout = layout;
    readWaitingFrom(this.document, this.room, (id) => layout.toSession(id));
  }

  /**
   * Throws unless the room still holds the baseline that this session opened, or none if it had
   * none. No session replaces one, and who joins after that would read another document. Only a
   * second seed of the room writes an entry that names no earlier one.
   */
  private refuseOtherBaseline(): void {
    const { layout } = this;
    const entry = baselineEntry(this.room);
    if (!entry && !layout) return;
    if (entry && !entry.deleted) {
      if (layout && entry.id.client === baselineWriterOf(layout.seed)) return;
      if (entry.origin === null && isBaselineClient(entry.id.client)) {
        throw new CollaborationSchemaError('concurrent-seed');
      }
    }
    throw new BaselineError('replaced');
  }

  private fail(error: unknown): void {
    const reason = error instanceof BaselineError ? error.message : 'unreadable';
    const failure =
      error instanceof CollaborationSchemaError
        ? error
        : new CollaborationSchemaError('invalid-baseline', `room baseline: ${reason}`);
    failures.set(this.document, failure);
  }

  /**
   * What the room received, or null when somebody wrote items of their own under an ID of the
   * baseline. No session reads those, so the room could place a later edit by an item that its
   * author does not have. A participant adds a group whole, and no group names an item of
   * another, so nothing divides one.
   */
  private changeFrom(from: ReadonlyMap<number, number>, deletes: Deletions): RoomChange | null {
    const { layout, room } = this;
    const change = new RoomChange(layout ? (id) => layout.toSession(id) : identity);
    for (const client of changedClients(room, from)) {
      if (!layout?.owns(client)) {
        change.itemsFrom(room, client, from.get(client) ?? 0);
      } else if (client === baselineWriterOf(layout.seed)) {
        if (Y.getState(room.store, client) > 1) return null;
      } else {
        // The baseline has the records of every group already.
        const collected = (range: ClockRange): void => change.delete(range);
        if (!holdsBaselineGroup(room, this.document, layout, client, collected)) return null;
      }
    }
    for (const { client, clock, length } of rangesOf(deletes)) {
      if (!layout) change.delete({ client, clock, length });
      else if (layout.isGroup(client) || !layout.owns(client)) {
        for (const range of layout.rangesInSession(client, clock, length)) change.delete(range);
      }
    }
    return change;
  }

  // --- from the session to the room ---------------------------------------------------------

  private readonly onDocument = (transaction: Y.Transaction): void => {
    if (!this.closed && !this.received.has(transaction)) {
      this.unsent = [...this.unsent, transaction];
    }
  };

  readonly sendChanges = (): void => {
    const { unsent } = this;
    if (unsent.length === 0 || failures.has(this.document)) return;
    const seeds = unsent.some(({ origin }) => origin === BOOTSTRAP_ORIGIN);
    const update = this.updateFor(unsent, seeds);
    if (update) {
      this.sending++;
      try {
        this.send(unsent, update, seeds);
      } finally {
        this.sending--;
      }
    } else this.unsent = [];
    // After its own seed, the session reads the room as every other participant does.
    if (this.layout && !this.reading && !this.closed) {
      this.reading = true;
      this.receiveAll();
    }
  };

  /** What the room gets for some transactions. Without it the session is no longer the room's. */
  private updateFor(changes: readonly Y.Transaction[], seeds: boolean): Uint8Array | null {
    try {
      return seeds ? this.seedUpdate() : this.editUpdate(changes);
    } catch (error) {
      this.fail(new BaselineError('unsent'));
      throw error;
    }
  }

  private send(changes: readonly Y.Transaction[], update: Uint8Array, seeds: boolean): void {
    const { room, document } = this;
    const joined = room._transaction !== null;
    let ran = false;
    const write = (carrier: Y.Transaction): void => {
      ran = true;
      // An update can wait for the groups that this change adds. Yjs then applies it here too.
      const alone = !awaitingUpdates(room) && !holdsChange(carrier);
      // A host can edit inside its own transaction, which holds its other changes too.
      if (!joined) (alone ? this.carried : this.completing).add(carrier);
      // Listeners of a host run before this. The edit of one took these changes to the room.
      if (this.unsent !== changes) return;
      this.unsent = [];
      const conflict = this.conflict(seeds);
      if (conflict) return this.fail(new BaselineError(conflict));
      const { local } = carrier;
      Y.applyUpdate(room, update);
      // An update marks the transaction as another participant's.
      carrier.local = local;
      for (const client of this.delivered.keys()) {
        this.delivered.set(client, Y.getState(document.store, client));
      }
    };
    const { origin, local } = changes[0]!;
    try {
      Y.transact(room, write, origin, local);
    } catch (error) {
      // A listener threw before Yjs ran the change, and Yjs leaves the transaction open. What
      // the session writes from now on needs this change, so it goes in with the next call.
      if (!ran) Y.transact(room, write, origin, local);
      throw error;
    }
  }

  /** Why the room would drop a part of what the session sends, or null. */
  private conflict(seeds: boolean): string | null {
    for (const [client, clock] of this.delivered) {
      // Somebody else wrote under the IDs of the change before the room got it.
      const written = Y.getState(this.document.store, client) > clock;
      if (written && Y.getState(this.room.store, client) > clock) return 'overtaken';
    }
    return seeds && this.occupied() ? 'occupied' : null;
  }

  private editUpdate(changes: readonly Y.Transaction[]): Uint8Array | null {
    const { layout, room, document } = this;
    /** The groups this change names, and the ones those name, that the room does not hold. */
    const groups = new Set<number>();
    const name = (client: number): void => {
      if (layout?.isGroup(client) && !layout.hasGroup(room, client)) groups.add(client);
    };
    const change = new RoomChange(
      layout
        ? (id) => {
            const named = layout.toRoom(id);
            name(named.client);
            return named;
          }
        : identity
    );
    for (const client of changedClients(document, this.delivered)) {
      const from = this.delivered.get(client);
      if (from !== undefined) change.itemsFrom(document, client, from);
    }
    for (const { deleteSet } of changes) {
      for (const { client, clock, length } of rangesOf(deleteSet)) {
        if (!layout) change.delete({ client, clock, length });
        else {
          for (const range of layout.rangesInRoom(client, clock, length)) {
            name(range.client);
            change.delete(range);
          }
        }
      }
    }
    // A set also visits what a visit adds.
    if (layout) for (const client of groups) layout.groupSection(document, client, change);
    return change.empty ? null : change.update();
  }

  /**
   * Whether the room would drop an entry of the seed. Anybody can write to a room that nobody
   * completed, and the session does not read that. A map keeps the entry of the higher client
   * ID. The session would then continue alone.
   */
  private occupied(): boolean {
    const { room, document } = this;
    if (baselineEntry(room)) return true;
    for (const name of [PACKAGE_META_KEY, SHARED_BLOBS_KEY]) {
      const written = document.getMap(name);
      for (const key of written.keys()) {
        const client = mapEntry(written, key)!.id.client;
        let entry: Y.Item | null = mapEntry(room.getMap(name), key) ?? null;
        for (; entry; entry = entry.left) if (entry.id.client > client) return true;
      }
    }
    return false;
  }

  /** The room of a new seed, or null for a seed that stopped early: it leaves the room empty. */
  private seedUpdate(): Uint8Array | null {
    const { document } = this;
    const layout = takeSeed(document);
    if (!layout) return null;
    const holder = new Y.Doc();
    holder.clientID = baselineWriterOf(layout.seed);
    holder.getMap(PACKAGE_BASELINE_KEY).set(BASELINE_FIELD, packOrRefuse(document, layout));
    const change = new RoomChange(identity);
    change.itemsFrom(holder, holder.clientID, 0);
    // The metadata and media the seed's session wrote: a server reads these.
    for (const client of document.store.clients.keys()) {
      if (client !== layout.seed) change.itemsFrom(document, client, 0);
    }
    this.use(layout);
    holder.destroy();
    return change.update();
  }
}

function packOrRefuse(document: Y.Doc, layout: SeedLayout): Uint8Array {
  try {
    return packBaseline(document, layout);
  } catch (error) {
    if (!(error instanceof BaselineError)) throw error;
    const code = error.message === 'too-large' ? 'baseline-too-large' : 'invalid-baseline';
    throw new CollaborationSchemaError(code, `room baseline: ${error.message}`);
  }
}

function* changedClients(document: Y.Doc, from: ReadonlyMap<number, number>): Generator<number> {
  // Yjs applies the items of higher client IDs first; its own updates list them so.
  const clients = [...document.store.clients.keys()].sort((a, b) => b - a);
  for (const client of clients) {
    if (structsOf(document, client).length === 0) continue;
    if (Y.getState(document.store, client) > (from.get(client) ?? 0)) yield client;
  }
}

/** Whether a transaction that is still open changed its document. */
function holdsChange({ doc, beforeState, deleteSet }: Y.Transaction): boolean {
  if (deleteSet.clients.size > 0) return true;
  for (const client of doc.store.clients.keys()) {
    if (Y.getState(doc.store, client) !== (beforeState.get(client) ?? 0)) return true;
  }
  return false;
}

function addDeletions({ clients }: Deletions, more: Deletions): void {
  for (const [client, ranges] of more.clients) {
    clients.set(client, [...(clients.get(client) ?? []), ...ranges]);
  }
}

function* rangesOf(deletes: Deletions) {
  for (const [client, items] of deletes.clients) {
    for (const { clock, len } of items) yield { client, clock, length: len };
  }
}

export function needsExpansion(room: Y.Doc): boolean {
  return !!baselineEntry(room) || holdsBaselineItems(room);
}

/**
 * Run `read` over every record of a room, without writing to the room.
 *
 * @throws CollaborationSchemaError `invalid-baseline` when the room's baseline cannot be read.
 */
export function readRoom<Result>(room: Y.Doc, read: (document: Y.Doc) => Result): Result {
  // A room of an earlier format has no baseline.
  if (!needsExpansion(room)) return read(room);
  const bridge = new RoomBridge(room);
  try {
    const failure = roomFailure(bridge.document);
    if (failure) throw failure;
    return read(bridge.document);
  } finally {
    bridge.close();
  }
}
