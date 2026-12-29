/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type {
  CanonicalPrimitiveJournal,
  CollaborationDocumentPort,
} from '@docx-editor.dev/core/collaboration/replication';
import {
  pendingRoomEdit,
  sharedRoomOf,
  publishingRoomChange,
  recoverHistory,
  sendChanges,
} from '../compact/bridge.ts';
import type { TreeDocOp } from '@docx-editor.dev/core/store';
import * as Y from 'yjs';
import { INLINE_FIELD } from './paragraph-text.ts';
import { PACKAGE_NODES_KEY } from './schema.ts';
import type { LogicalIdentityMap } from '../document-identity.ts';
import type { HistoryGroupCapture } from './history-group-capture.ts';
import { markGroupStep } from './history-undone.ts';
import { TEXT_DECISIONS_KEY, textDecisionsOf } from './paragraph-text-decisions.ts';
import { TEXT_DELETIONS_KEY, textDeletionsOf } from './paragraph-text-deletions.ts';
import { TEXT_MARKS_KEY, textMarksOf } from './paragraph-text-marks.ts';
import { QueuedTextHistory } from './queued-text-history.ts';
import type { DocumentRegistry } from './registry.ts';
import { changedKeysOf } from './yjs-items.ts';

type StackItem = Y.UndoManager['undoStack'][number];

// Bound feedback when every change listener invocation starts another delivery.
// One pass covers any number of edits made during the previous read.
const MAX_REFRESH_PASSES = 16;
// Multiple sessions can share one provider. A stopped Y.Doc cannot deliver
// changes from any of them. Recovery uses a fresh document.
const stoppedRooms = new WeakSet<Y.Doc>();

/**
 * A host listener can throw between a shared write and its history entry.
 * Undoing half a join can erase w:t (CT_Text, ECMA-376 Part 1 §17.3.3.31).
 * Track only the current delivery. The stack owns each interrupted step.
 */
export class HistoryDelivery {
  private readonly interrupted = new WeakSet<StackItem>();
  private readonly typing = new QueuedTextHistory();
  private readonly pending = new Set<Y.Transaction>();
  private latest: Y.Transaction | null = null;
  private earlierPeers = 0;
  private scheduled = false;
  private destroyed = false;
  private active = false;
  private readonly room: Y.Doc;
  private reporting = false;
  private relaying = false;
  private draft = false;
  private reading = 0;
  private realignPending = false;
  private flushing = false;
  private requested: { full: boolean; local: boolean; held: boolean } | null = null;
  private completions = 0;
  private gaps = 0;

  constructor(
    private readonly manager: Y.UndoManager,
    private readonly groups: HistoryGroupCapture,
    private readonly origin: unknown,
    private readonly stop: (detail: string) => void,
    private readonly publish: (full: boolean, local: boolean) => void,
    private readonly refresh: (local: boolean) => void
  ) {
    this.room = sharedRoomOf(manager.doc);
    this.room.on('beforeAllTransactions', this.beginRoom);
    this.room.on('afterTransactionCleanup', this.relayRoom);
    this.room.on('afterAllTransactions', this.endRoom);
    // The manager registered its own afterTransaction listener first.
    manager.doc.on('beforeAllTransactions', this.begin);
    manager.doc.on('beforeTransaction', this.start);
    manager.doc.on('afterTransaction', this.recorded);
    manager.doc.on('afterAllTransactions', this.finish);
    manager.on('stack-item-added', this.recordTyping);
    manager.on('stack-item-updated', this.recordTyping);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.active = false;
    this.requested = null;
    this.clearPending();
    this.room.off('beforeAllTransactions', this.beginRoom);
    this.room.off('afterTransactionCleanup', this.relayRoom);
    this.room.off('afterAllTransactions', this.endRoom);
    this.manager.doc.off('beforeAllTransactions', this.begin);
    this.manager.doc.off('beforeTransaction', this.start);
    this.manager.doc.off('afterTransaction', this.recorded);
    this.manager.doc.off('afterAllTransactions', this.finish);
    this.manager.off('stack-item-added', this.recordTyping);
    this.manager.off('stack-item-updated', this.recordTyping);
  }

  get installing(): boolean {
    return this.reading > 0;
  }

  beginInstall(full: boolean, local: boolean, immediate: boolean): boolean {
    if (this.draft) return false;
    if (this.reading >= MAX_REFRESH_PASSES) {
      this.stop('A change listener kept updating the document. Reopen the room.');
      return false;
    }
    if (this.reading && !immediate) {
      // A listener delivered another update. Preserve a full rebuild request
      // and treat a batch with any remote changes as a remote edit.
      this.requestRefresh(full, local);
      return false;
    }
    // A queued repair can publish the pre-edit view while a later local
    // transaction still waits for its observers. Keep the first read synchronous
    // for provider callbacks and refresh once after all indexes catch up.
    if (this.pending.size > 0) this.requestRefresh();
    this.reading++;
    return true;
  }

  cancelRefresh(): void {
    this.requested = null;
  }

  endInstall(): void {
    this.reading--;
  }

  // An update listener can already read a recorded step. Executing it must wait
  // for the other writes in this delivery, including edits from change listeners.
  hasStep(direction: 'undo' | 'redo'): boolean {
    const stack = direction === 'undo' ? this.manager.undoStack : this.manager.redoStack;
    const step = stack.at(-1);
    return this.pending.size === 0 && step !== undefined && !this.interrupted.has(step);
  }

  // A listener can join w:p elements (CT_P, ECMA-376 Part 1 §17.3.1.22)
  // and edit w:t (CT_Text, §17.3.3.31) while the store publishes another
  // commit. The view already contains both edits. Reading the room between
  // the two journals would overwrite the text. The last edit can be plain
  // typing, which never asks for a read on its own.
  takeRealignment(drift: boolean, port: CollaborationDocumentPort | null): boolean {
    if (!drift && !this.realignPending) return false;
    this.realignPending = port?.hasPendingJournals() ?? false;
    return !this.realignPending;
  }

  // Keep the identities of a held edit through later listener calls in this
  // delivery. Ordinary writes still need their new paragraph IDs immediately.
  deferRealignment(held: boolean): boolean {
    return (held || this.requested?.held === true) && this.requestRefresh(false, true, true);
  }

  // A queued deletion repair can restore the view from before the held edit.
  // Keep the visible edit until its observers run. Never delay a peer update.
  deferRepair(): boolean {
    return (
      this.requested?.held === true && this.pending.size > 0 && this.requestRefresh(false, false)
    );
  }

  /**
   * A listener can join two w:p elements (CT_P, ECMA-376 Part 1 §17.3.1.22)
   * during a remote install. The writer already committed the w:t text
   * (CT_Text, §17.3.3.31), but the indexes still show the old paragraphs.
   * Request one incremental read when all transactions finish. Never delay a write.
   */
  private requestRefresh(full = false, local = true, held = false): boolean {
    if (!this.delivering || this.destroyed) return false;
    if (this.requested) {
      this.requested.full ||= full;
      this.requested.local &&= local;
      this.requested.held ||= held;
    } else this.requested = { full, local, held };
    return true;
  }

  /** A follow-up read must finish before undo can select the last complete step. */
  get refreshing(): boolean {
    return (
      this.active || this.flushing || (this.relaying && !publishingRoomChange(this.manager.doc))
    );
  }

  get delivering(): boolean {
    return this.active || this.installing || this.flushing;
  }

  // A refresh can notify a listener again. Only the outer reader drains
  // requests, after it has applied the edits from the previous notification.
  flushReads(): void {
    if (!this.requested || this.delivering) return;
    this.flushing = true;
    try {
      for (let pass = 0; this.requested && !this.active && !this.destroyed; pass++) {
        const { full, local } = this.requested;
        this.requested = null;
        if (pass === MAX_REFRESH_PASSES) {
          this.stop('A change listener kept updating the document. Reopen the room.');
          return;
        }
        this.publish(full, local);
      }
    } finally {
      this.flushing = false;
    }
  }

  runStep(pop: () => void): void {
    const before = this.completions;
    const gaps = this.gaps;
    try {
      pop();
    } catch (error) {
      recoverHistory(this.manager.doc);
      // An earlier host listener can even prevent begin from running.
      if (this.completions === before || this.manager.doc._transaction) this.begin();
      throw error;
    } finally {
      // A group temporarily removes older steps during the pop. Block them
      // after the stack is complete, including a repair that pushed a new step.
      if (this.gaps !== gaps) this.blockHistory();
    }
  }

  capture<T>(journal: CanonicalPrimitiveJournal, publish: (written: () => void) => T): T {
    let committed = false;
    try {
      return this.groups.captureJournal(journal, this.origin, () =>
        publish(() => {
          committed = true;
        })
      );
    } catch (error) {
      // The editor committed first. If Yjs never ran the write, rebuilding from the
      // room would replace the only copy. Leave the local file available for recovery.
      if (!committed && !this.destroyed) {
        this.draft = true;
        this.destroy();
        this.stop('A local edit may be missing from the room. Save a local copy.');
      }
      throw error;
    }
  }

  sendRoomChanges(): void {
    const nested = this.room._transaction !== null || this.room._transactionCleanups.length > 0;
    try {
      sendChanges(this.manager.doc);
    } catch (error) {
      // A provider can throw before our cleanup listener runs. Refuse
      // writes immediately, even before the scheduled status check.
      if (!nested && (this.room._transaction || this.room._transactionCleanups.length)) {
        stoppedRooms.add(this.room);
        this.scheduleCheck();
      }
      throw error;
    }
  }

  // A host registered first can throw before Yjs notifies this session at all.
  // A write now would reuse that open transaction without sending its update.
  missedStart(): boolean {
    if (stoppedRooms.has(this.room)) {
      if (!this.destroyed) this.scheduleCheck();
      return true;
    }
    if (this.destroyed) return false;
    if (
      (this.reporting || !this.room._transaction) &&
      (this.active || !this.manager.doc._transaction)
    )
      return false;
    this.scheduleCheck();
    return true;
  }

  // The host can stop delivery after the private history already recorded
  // a complete step. A stopped provider cannot send the next undo.
  private readonly beginRoom = (): void => {
    this.reporting = true;
    this.scheduleCheck();
  };
  private readonly relayRoom = (): void => {
    this.relaying = true;
  };
  private readonly endRoom = (): void => {
    this.reporting = false;
    this.relaying = false;
  };

  private readonly begin = (): void => {
    this.active = true;
    this.scheduleCheck();
  };

  private scheduleCheck(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(this.check);
  }

  // A throwing provider can stop cleanup before afterAllTransactions. Yjs delivery
  // is synchronous. Check once after all the writes in this task.
  private readonly check = (): void => {
    this.scheduled = false;
    if (this.destroyed || this.draft) return;
    if (
      stoppedRooms.has(this.room) ||
      this.room._transaction ||
      this.room._transactionCleanups.length
    ) {
      stoppedRooms.add(this.room);
      this.destroy();
      this.stop('Yjs did not finish room delivery.');
      return;
    }
    this.endRoom();
    if (!this.active && !this.manager.doc._transaction) return;
    // Yjs empties the cleanup queue before notifying afterAllTransactions.
    // An earlier listener can interrupt that notification after every write was
    // recorded. Refresh the view once, then allow the complete step.
    const doc = this.manager.doc;
    if (!doc._transaction && doc._transactionCleanups.length === 0 && this.pending.size === 0) {
      this.requested = null; // The full recovery below includes the queued edit.
      this.finish();
      this.refresh(true);
      return;
    }
    // During a healthy beforeAllTransactions callback, begin and finish run
    // before this check. An open transaction here did not complete.
    try {
      this.stop('Yjs did not finish delivery.');
    } finally {
      if (this.active && !this.destroyed) {
        // A stopped provider can leave the text repair waiting for cleanup.
        if (doc._transaction) this.pending.add(doc._transaction);
        for (const tx of this.pending) refreshTextChanges(tx);
        this.refresh(true);
      }
      this.destroy();
    }
  };

  private readonly start = (tx: Y.Transaction): void => {
    if (tx.origin === this.origin) this.groups.noteWrite(tx);
    // Y.applyUpdate inside a host transaction sets local to false after
    // beforeTransaction. Classify it only once the next transaction begins.
    if (this.latest?.local === false) this.earlierPeers++;
    this.latest = tx;
    this.pending.add(tx);
  };

  private readonly recordTyping = ({
    stackItem,
    changedParentTypes,
  }: {
    stackItem: StackItem;
    changedParentTypes: Y.Transaction['changedParentTypes'];
  }): void => {
    this.typing.capture(stackItem, this.pending, changedParentTypes, this.origin);
  };

  private readonly recorded = (tx: Y.Transaction): void => {
    this.groups.finishCapture();
    this.typing.recorded(tx);
    if (!this.pending.delete(tx)) return;
    if (tx === this.latest) this.latest = null;
    else if (!tx.local) this.earlierPeers--;
  };

  private clearPending(): void {
    this.pending.clear();
    this.latest = null;
    this.earlierPeers = 0;
  }

  /**
   * A provider can call the editor before it sees the received w:t
   * (CT_Text, ECMA-376 Part 1 §17.3.3.31). The same offset can now
   * delete a different letter. Never write into the peer's transaction.
   */
  blocksEdit(
    ops: readonly TreeDocOp[],
    registry: DocumentRegistry,
    identities: LogicalIdentityMap
  ): boolean {
    if (this.manager.doc._transaction?.local === false || this.earlierPeers > 0) return true;
    const roomEdit = pendingRoomEdit(this.manager.doc);
    if (roomEdit === 'wait' || (roomEdit && this.latest?.local === false)) return true;
    const tx = roomEdit ?? this.latest;
    if (!tx || tx.local) return false;
    if (!this.reading || !ops.length) return true;

    // A change listener can still type in an independent w:p (CT_P,
    // §17.3.1.22). Check the target in the one queued update. Do not
    // walk the pending transactions or assume that an unchanged ID
    // guarantees the same text, especially after a join.
    const changed: ReadonlyMap<object, ReadonlySet<string | null>> = tx.changed;
    // A room and its private document have different Yjs objects for the
    // same paragraph. Compare identities in the transaction's own document.
    // A provider can still hold an untyped root. Calling getMap would
    // replace that root while the transaction still names the original.
    const nodes = tx.doc.share.get(PACKAGE_NODES_KEY);
    if (!nodes) return true;
    for (const op of ops) {
      if (op.op !== 'insertText' && op.op !== 'deleteText') return true;
      const id = identities.resolve(op.paragraphId);
      const item = nodes._map.get(id);
      if (!item || item.deleted || !(item.content instanceof Y.ContentType)) return true;
      const record = item.content.type;
      if (!(record instanceof Y.Map)) return true;
      const text = record.get(INLINE_FIELD);
      if (
        !(text instanceof Y.Text) ||
        changed.has(text) ||
        changed.has(record) ||
        changed.get(nodes)?.has(id) ||
        registry.isTombstoned(id) ||
        registry.inline.follow.dependsOnOtherText(id)
      )
        return true;
    }
    return false;
  }

  private readonly finish = (): void => {
    this.completions++;
    this.active = false;
    if (this.draft || this.destroyed) return;
    if (this.pending.size === 0) {
      this.flushReads();
      return;
    }
    this.requested = null;
    let local = false;
    for (const tx of this.pending) {
      if (tx.origin === this.origin || tx.origin === this.manager) local = true;
      refreshTextChanges(tx);
    }
    this.clearPending();
    if (local) {
      this.gaps++;
      this.blockHistory();
    }
    this.refresh(local);
  };

  private blockHistory(): void {
    this.groups.reset();
    this.manager.stopCapturing();
    for (const stack of [this.manager.undoStack, this.manager.redoStack]) {
      const step = stack.at(-1);
      if (!step) continue;
      // A newer step with no surviving edits must stop at this entry too.
      markGroupStep(step);
      this.interrupted.add(step);
    }
  }
}

// A host can throw in beforeObserverCalls before the text indexes read a
// transaction. Refresh only changed keys, including keys that no longer exist.
// Otherwise rebuilding the paragraphs would use stale deletion or move data.
function refreshTextChanges(tx: Y.Transaction): void {
  const doc = tx.doc;
  const deletions = changedKeysOf(tx, doc.getMap(TEXT_DELETIONS_KEY));
  if (deletions) textDeletionsOf(doc).refreshKeys(deletions);
  const marks = changedKeysOf(tx, doc.getMap(TEXT_MARKS_KEY));
  if (marks) textMarksOf(doc).refreshKeys(marks);
  const decisions = changedKeysOf(tx, doc.getMap(TEXT_DECISIONS_KEY));
  if (decisions) textDecisionsOf(doc).refreshKeys(decisions);
}
