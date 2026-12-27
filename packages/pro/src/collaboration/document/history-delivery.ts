/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type { CanonicalPrimitiveJournal } from '@docx-editor.dev/core/collaboration/replication';
import type * as Y from 'yjs';
import type { HistoryGroupCapture } from './history-group-capture.ts';
import { markGroupStep } from './history-undone.ts';
import { TEXT_DECISIONS_KEY, textDecisionsOf } from './paragraph-text-decisions.ts';
import { TEXT_DELETIONS_KEY, textDeletionsOf } from './paragraph-text-deletions.ts';
import { TEXT_MARKS_KEY, textMarksOf } from './paragraph-text-marks.ts';
import { changedKeysOf } from './yjs-items.ts';

type StackItem = Y.UndoManager['undoStack'][number];

/**
 * A host listener can throw between a shared write and its history entry.
 * Undoing half a join can erase w:t (CT_Text, ECMA-376 Part 1 §17.3.3.31).
 * Track only the current delivery. The stack owns each interrupted step.
 */
export class HistoryDelivery {
  private readonly interrupted = new WeakSet<StackItem>();
  private readonly pending = new Set<Y.Transaction>();
  private scheduled = false;
  private destroyed = false;
  private active = false;
  private draft = false;
  private completions = 0;
  private gaps = 0;

  constructor(
    private readonly manager: Y.UndoManager,
    private readonly groups: HistoryGroupCapture,
    private readonly origin: unknown,
    private readonly stop: (detail: string) => void,
    private readonly refresh: (local: boolean) => void
  ) {
    // The manager registered its own afterTransaction listener first.
    manager.doc.on('beforeAllTransactions', this.begin);
    manager.doc.on('beforeTransaction', this.start);
    manager.doc.on('afterTransaction', this.recorded);
    manager.doc.on('afterAllTransactions', this.finish);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.active = false;
    this.pending.clear();
    this.manager.doc.off('beforeAllTransactions', this.begin);
    this.manager.doc.off('beforeTransaction', this.start);
    this.manager.doc.off('afterTransaction', this.recorded);
    this.manager.doc.off('afterAllTransactions', this.finish);
  }

  get holdsDraft(): boolean {
    return this.draft;
  }

  // An update listener can already read a recorded step. Executing it must wait
  // for the other writes in this delivery, including edits from change listeners.
  hasStep(direction: 'undo' | 'redo'): boolean {
    const stack = direction === 'undo' ? this.manager.undoStack : this.manager.redoStack;
    const step = stack.at(-1);
    return this.pending.size === 0 && step !== undefined && !this.interrupted.has(step);
  }

  get delivering(): boolean {
    return this.active;
  }

  runStep(pop: () => void): void {
    const before = this.completions;
    const gaps = this.gaps;
    try {
      pop();
    } catch (error) {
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

  // A host registered first can throw before Yjs notifies this session at all.
  // A write now would reuse that open transaction without sending its update.
  missedStart(): boolean {
    if (this.destroyed || this.active || !this.manager.doc._transaction) return false;
    this.scheduleCheck();
    return true;
  }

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
    if (!this.active && !this.manager.doc._transaction) return;
    // Yjs empties the cleanup queue before notifying afterAllTransactions.
    // An earlier listener can interrupt that notification after every write was
    // recorded. Refresh the view once, then allow the complete step.
    const doc = this.manager.doc;
    if (!doc._transaction && doc._transactionCleanups.length === 0 && this.pending.size === 0) {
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
    this.pending.add(tx);
  };

  private readonly recorded = (tx: Y.Transaction): void => {
    this.pending.delete(tx);
  };

  private readonly finish = (): void => {
    this.completions++;
    this.active = false;
    if (this.pending.size === 0 || this.draft) return;
    let local = false;
    for (const tx of this.pending) {
      if (tx.origin === this.origin || tx.origin === this.manager) local = true;
      refreshTextChanges(tx);
    }
    this.pending.clear();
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
