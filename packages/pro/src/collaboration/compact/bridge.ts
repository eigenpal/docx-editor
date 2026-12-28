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
 * knows about baselines. The bridge carries each transaction between the two. It adds a group
 * of baseline records to the room with the first change that names one of them.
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

/** What the room gets from the session's document: one transaction, or some together. */
interface SessionChange extends Pick<Y.Transaction, 'origin' | 'local' | 'beforeState'> {
  readonly deleteSet: Deletions;
}

const bridges = new WeakMap<Y.Doc, RoomBridge>();
const failures = new WeakMap<Y.Doc, CollaborationSchemaError>();

/** The shared room behind a session's document, or `document` itself without a bridge. */
export const sharedRoomOf = (document: Y.Doc): Y.Doc => bridges.get(document)?.room ?? document;

/** The clock at which a session's next change starts, under the ID that change writes with. */
export function nextClockOf(document: Y.Doc): number {
  bridges.get(document)?.settleWriter();
  return Y.getState(document.store, document.clientID);
}

/**
 * Give the session's document no change of the room while `busy` returns true: the session has
 * an edit that is not in its document yet, and its positions are those of the document as it
 * is. The session calls `catchUp` when it is done.
 */
export function holdRoomWhile(document: Y.Doc, busy: () => boolean): void {
  bridges.get(document)?.holdWhile(busy);
}

/**
 * Keep the changes of the session's document from the room until the returned function runs. The
 * room then gets them as one change.
 */
export const holdChanges = (document: Y.Doc): (() => void) =>
  bridges.get(document)?.holdChanges() ?? (() => {});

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
  /** The ID each transaction of the session writes with. */
  private readonly writerOf = new WeakMap<SessionChange, number>();
  /** The clock up to which the room got what the session wrote, for each ID it wrote with. */
  private readonly delivered = new Map<number, number>();
  /** What the room received since the session's document waits for the session. */
  private missed: { from: ReadonlyMap<number, number>; deletes: Deletions } | null = null;
  /** Transactions of the session that the room gets later. */
  private unsent: Y.Transaction[] | null = null;
  private busy = (): boolean => false;
  private closing = false;

  constructor(readonly room: Y.Doc) {
    this.document = new Y.Doc({ gc: room.gc, gcFilter: room.gcFilter });
    this.stopKeepingMarkers = [room, this.document].map(keepFormattingMarkers);
    bridges.set(this.document, this);
    readWaitingFrom(this.document, room, identity);
    this.receiveAll();
    this.takeWriter();
    expectSeed(this.document);
    room.on('afterTransaction', this.onRoom);
    room.on('afterTransactionCleanup', this.onRoomCleanup);
    this.document.on('beforeTransaction', this.beforeDocument);
    this.document.on('afterTransactionCleanup', this.onDocument);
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
  settleWriter(): void {
    const { room, document, writer } = this;
    const used = Y.getState(room.store, writer) > Y.getState(document.store, writer);
    if (used || document.clientID !== writer) this.takeWriter();
  }

  /** The clock up to which the session wrote, for each ID it wrote with. */
  private written(): Map<number, number> {
    const { store } = this.document;
    return new Map([...this.delivered.keys()].map((client) => [client, Y.getState(store, client)]));
  }

  /** Why the room would drop a part of the session's change, or null. */
  private conflictOf(change: SessionChange, written: Map<number, number>): string | null {
    const writer = this.writerOf.get(change)!;
    // The room can have all of it: a change also brings what the session wrote after it.
    const from = Math.max(change.beforeState.get(writer) ?? 0, this.delivered.get(writer) ?? 0);
    // Somebody else wrote under the IDs of the change while it was on its way.
    if (written.get(writer)! > from && Y.getState(this.room.store, writer) > from) {
      return 'overtaken';
    }
    return change.origin === BOOTSTRAP_ORIGIN && this.occupied() ? 'occupied' : null;
  }

  /**
   * Release the private document, and leave the room as it is. A listener can end the session
   * while its changes are on their way, and these go to the room first.
   */
  close(): void {
    this.closing = this.busy();
    if (this.closing) return;
    writersOf(this.room).delete(this.writer);
    for (const stop of this.stopKeepingMarkers) stop();
    this.room.off('afterTransaction', this.onRoom);
    this.room.off('afterTransactionCleanup', this.onRoomCleanup);
    this.document.off('beforeTransaction', this.beforeDocument);
    this.document.off('afterTransactionCleanup', this.onDocument);
    this.missed = null;
    this.document.destroy();
  }

  // --- from the room to the session ---------------------------------------------------------

  private readonly onRoom = (transaction: Y.Transaction): void => {
    if (this.carried.has(transaction)) return;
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
      // The session's step can end with an error, and then nothing else says that it ended.
      queueMicrotask(() => this.receiveMissed());
    }
    this.catchUp();
  };

  holdWhile(busy: () => boolean): void {
    this.busy = busy;
  }

  catchUp(): void {
    if (this.busy()) return;
    if (this.closing) this.close();
    else this.receiveMissed();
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
    if (!change.empty) Y.applyUpdate(this.document, change.update());
    this.refuseOtherBaseline();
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

  private readonly beforeDocument = (transaction: Y.Transaction): void => {
    this.settleWriter();
    this.writerOf.set(transaction, this.writer);
  };

  private readonly onDocument = (transaction: Y.Transaction): void => {
    if (this.received.has(transaction)) return;
    if (this.unsent) this.unsent.push(transaction);
    else throwAfterEvents(this.document, () => this.deliver(transaction));
  };

  holdChanges(): () => void {
    const unsent: Y.Transaction[] = (this.unsent = []);
    return () => {
      this.unsent = null;
      const [first] = unsent;
      if (!first) return;
      const { origin, local, beforeState } = first;
      const change = { origin, local, beforeState, deleteSet: { clients: new Map() } };
      for (const { deleteSet } of unsent) addDeletions(change.deleteSet, deleteSet);
      this.writerOf.set(change, this.writerOf.get(first)!);
      this.deliver(change);
    };
  }

  private deliver(change: SessionChange): void {
    if (failures.has(this.document)) return;
    const update = this.updateFor(change);
    if (update) this.send(change, update, this.written());
    // After its own seed, the session reads the room as every other participant does.
    if (this.layout && !this.reading) {
      this.reading = true;
      this.receiveAll();
    }
  }

  /** What the room gets for a change. Without it the session is no longer the room's. */
  private updateFor(change: SessionChange): Uint8Array | null {
    try {
      return change.origin === BOOTSTRAP_ORIGIN ? this.seedUpdate() : this.editUpdate(change);
    } catch (error) {
      this.fail(new BaselineError('unsent'));
      throw error;
    }
  }

  private send(change: SessionChange, update: Uint8Array, written: Map<number, number>): void {
    const { room } = this;
    const joined = room._transaction !== null;
    let sent = false;
    const write = (carrier: Y.Transaction): void => {
      sent = true;
      // Listeners of a host run before this, and what they change is in the same transaction.
      const conflict = this.conflictOf(change, written);
      // An update can wait for the groups that this change adds. Yjs then applies it here too.
      const alone = !awaitingUpdates(room) && !holdsChange(carrier);
      // A host can edit inside its own transaction, which holds its other changes too.
      if (!joined) (alone ? this.carried : this.completing).add(carrier);
      if (conflict) return this.fail(new BaselineError(conflict));
      const { local } = carrier;
      Y.applyUpdate(room, update);
      // An update marks the transaction as another participant's.
      carrier.local = local;
      for (const [client, clock] of written) this.delivered.set(client, clock);
    };
    const { origin, local } = change;
    try {
      Y.transact(room, write, origin, local);
    } catch (error) {
      // A listener threw before Yjs ran the change, and Yjs leaves the transaction open. What
      // the session writes from now on needs this change, so it goes in with the next call.
      if (!sent) Y.transact(room, write, origin, local);
      throw error;
    }
  }

  private editUpdate({ beforeState, deleteSet }: SessionChange): Uint8Array | null {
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
    for (const client of changedClients(document, beforeState)) {
      if (client === layout?.seed) continue;
      change.itemsFrom(document, client, beforeState.get(client) ?? 0);
    }
    for (const { client, clock, length } of rangesOf(deleteSet)) {
      if (!layout) change.delete({ client, clock, length });
      else {
        for (const range of layout.rangesInRoom(client, clock, length)) {
          name(range.client);
          change.delete(range);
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

/**
 * Run `read` over every record of a room, without writing to the room.
 *
 * @throws CollaborationSchemaError `invalid-baseline` when the room's baseline cannot be read.
 */
export function readRoom<Result>(room: Y.Doc, read: (document: Y.Doc) => Result): Result {
  // A room of an earlier format has no baseline.
  if (!baselineEntry(room) && !holdsBaselineItems(room)) return read(room);
  const bridge = new RoomBridge(room);
  try {
    const failure = roomFailure(bridge.document);
    if (failure) throw failure;
    return read(bridge.document);
  } finally {
    bridge.close();
  }
}
