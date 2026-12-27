/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// How a history group shapes the shared undo item the next local journal joins.
//
// Y.UndoManager merges a local change into the item on top of its stack when the change
// lands inside `captureTimeout` of the previous one, and starts a new item otherwise or
// after `stopCapturing`. A history group is a stronger statement than the clock: frames of
// ONE gesture merge however long the gesture lasts, so the capture window is re-armed ahead
// of each frame; and a change of group — into one, out of one, or between two — is a
// boundary, so the capture is stopped. Journals with no group keep the clock rule, which
// is what lets a run of keystrokes stay one item.
//
// A host undo group pins one group over every local journal, whatever group the journal
// names, until it is unpinned. A refused or thrown frame does not end a pinned group: the
// item that holds the group's earlier writes stays the one later writes join.
import type { HistoryGroup } from '@docx-editor.dev/core/store';
import type * as Y from 'yjs';
import {
  historyGroupOfJournal,
  isJournalOutsideUndo,
  isNewCommentJournal,
  registerUndoHistoryPosition,
  reportHistoryGroup,
  type CanonicalPrimitiveJournal,
} from '@docx-editor.dev/core/collaboration/replication';
import { markCommentStep, markGroupStep, unmarkCommentStep } from './history-undone.ts';
import { noteStepStates } from './paragraph-text-restored-strikes.ts';
import { publishOutsideUndo } from '../document-outside-undo.ts';

type StackItem = Y.UndoManager['undoStack'][number];
type Pop = (event: { stackItem: StackItem; type: 'undo' | 'redo' }) => void;

/** The group of the last local journal applied, and what the next one does about it. */
export class HistoryGroupCapture {
  private previous: HistoryGroup | undefined;
  /**
   * The undo item the open gesture's frames have been merging into, or `undefined` when
   * the gesture has not put one on the stack yet. Re-arming the window is only right while
   * THAT item is on top: a frame whose shared transaction changed nothing tracked pushes no
   * item, and re-arming after it would merge the next frame into whatever the user did
   * before the gesture began.
   */
  private gestureItem: StackItem | undefined;
  /** Set while a grouped journal's own transaction runs: only ITS item is the gesture's. */
  private capturing = false;
  private captured = false;
  /** The host undo group every local journal joins while it is open. */
  private pinned: HistoryGroup | undefined;
  // A listener can close a host group before the remote install publishes its
  // journals, or before Yjs records the transactions they started.
  private readonly held = new WeakMap<CanonicalPrimitiveJournal, HistoryGroup | null>();
  private publishing: HistoryGroup | undefined;
  private readonly hostGroup = Symbol('host undo group');
  private recording: HistoryGroup | undefined;
  private savedWindow: number | undefined;
  /** The undo item that the journal now being published started, and the one it joined. */
  private added: StackItem | undefined;
  private merged: StackItem | undefined;
  readonly onPopped?: Pop;

  constructor(
    private readonly undoManager: Y.UndoManager,
    owner?: object,
    identities?: { resolve(id: string): string }
  ) {
    const noteItem = (event: { stackItem: StackItem; type: 'undo' | 'redo' }): void => {
      if (event.type !== 'undo') return;
      if (this.recording !== undefined) {
        event.stackItem.meta.set(this.hostGroup, this.recording);
        markGroupStep(event.stackItem);
        if (this.recording !== this.pinned) {
          this.undoManager.stopCapturing();
          return;
        }
        this.gestureItem = event.stackItem;
        this.captured = true;
      } else if (this.capturing) {
        this.gestureItem = event.stackItem;
        this.captured = true;
        if (this.pinned !== undefined) markGroupStep(event.stackItem);
      }
    };
    undoManager.on('stack-item-added', noteItem);
    undoManager.on('stack-item-updated', noteItem);
    undoManager.on('stack-item-added', (event: { stackItem: StackItem; type: 'undo' | 'redo' }) => {
      if (event.type === 'undo') this.added = event.stackItem;
    });
    undoManager.on(
      'stack-item-updated',
      (event: { stackItem: StackItem; type: 'undo' | 'redo' }) => {
        if (event.type === 'undo') this.merged = event.stackItem;
      }
    );
    noteStepStates(undoManager);
    if (owner)
      this.onPopped = bindHistoryPosition(
        owner,
        undoManager,
        () => this.reset(),
        identities?.resolve.bind(identities)
      );
  }

  /** Remember membership at commit, including writes outside a host group. */
  hold(journal: CanonicalPrimitiveJournal): void {
    this.held.set(journal, this.pinned ?? null);
  }

  /** Yjs keeps transaction and stack metadata local to this session. */
  noteWrite(tx: Y.Transaction): void {
    if (this.publishing !== undefined) tx.meta.set(this.hostGroup, this.publishing);
  }

  // Yjs calls captureTransaction before it merges a step. A queued write can
  // reach this point after capture() returned. Extend only the same host group.
  prepareCapture(tx: Y.Transaction): boolean {
    const group = tx.meta.get(this.hostGroup) as HistoryGroup | undefined;
    if (group === undefined) return true;
    this.recording = group;
    const manager = this.undoManager;
    if (manager.undoStack.at(-1)?.meta.get(this.hostGroup) === group) {
      this.savedWindow = manager.captureTimeout;
      manager.lastChange = Date.now();
      manager.captureTimeout = Number.POSITIVE_INFINITY;
    } else manager.stopCapturing();
    return true;
  }

  // HistoryDelivery observes afterTransaction immediately after the manager.
  // Even a write with no tracked changes must restore the typing window.
  finishCapture(): void {
    if (this.savedWindow !== undefined) this.undoManager.captureTimeout = this.savedWindow;
    this.savedWindow = undefined;
    this.recording = undefined;
  }

  /**
   * Run one local journal's shared transaction as a frame of `group` (or of no gesture).
   *
   * The manager is prepared first, and the item the transaction lands on is remembered as
   * the gesture's — so the next frame merges only into THAT item, never into whatever an
   * unrelated local write may have pushed in between.
   */
  capture<T>(journalGroup: HistoryGroup | undefined, run: () => T): T {
    const group = this.pinned ?? journalGroup;
    const previous = this.previous;
    this.previous = group;
    const stack = this.undoManager.undoStack;
    const window = this.undoManager.captureTimeout;
    if (group === previous && group !== undefined && stack[stack.length - 1] === this.gestureItem) {
      // The merge rule is `now - lastChange < captureTimeout`, measured when the transaction
      // ENDS. A frame of an open gesture merges whatever the clock says and however long its
      // body runs, so the window is opened wide for exactly this transaction.
      this.undoManager.lastChange = Date.now();
      this.undoManager.captureTimeout = Number.POSITIVE_INFINITY;
    } else {
      if (group !== previous || group !== undefined) this.undoManager.stopCapturing();
      this.gestureItem = undefined;
    }
    const priorItem = this.gestureItem;
    this.captured = false;
    this.capturing = group !== undefined;
    try {
      const result = run();
      if (this.captured)
        reportHistoryGroup(journalGroup, this.gestureItem === priorItem ? 'extended' : 'started');
      return result;
    } catch (error) {
      // The frame never landed: forget it, as a refusal does, or the next frame would merge
      // into an item that does not hold it.
      this.refused();
      throw error;
    } finally {
      this.capturing = false;
      this.undoManager.captureTimeout = window;
    }
  }

  /**
   * Publish one local journal: setup outside undo (see `isJournalOutsideUndo`), anything
   * else as a frame of its history group.
   */
  captureJournal<T>(journal: CanonicalPrimitiveJournal, origin: unknown, publish: () => T): T {
    if (isJournalOutsideUndo(journal)) return publishOutsideUndo(this.undoManager, origin, publish);
    // A journal that adds one comment and nothing else is a step of its own, whatever the clock
    // says, and the step carries a mark:
    // its undo changes nothing when another participant replied to the comment
    // (`undo-replied-comment.ts`). A history group still merges its frames, because `capture`
    // opens the window again for them, and a step that another journal joins loses the mark.
    const comment = isNewCommentJournal(journal);
    if (comment) this.undoManager.stopCapturing();
    this.added = undefined;
    this.merged = undefined;
    const held = this.held.get(journal);
    this.held.delete(journal);
    const outer = this.publishing;
    this.publishing = held === undefined ? this.pinned : (held ?? undefined);
    try {
      return this.capture(historyGroupOfJournal(journal), publish);
    } finally {
      this.publishing = outer;
      // A second transaction of this journal can join the step that it started. Only a journal
      // that joins an earlier step makes that step a mixed one.
      if (this.merged && this.merged !== this.added) {
        unmarkCommentStep(this.merged, this.pinned !== undefined);
      }
      if (comment && this.added) markCommentStep(this.added, this.undoManager.doc);
      if (comment) this.undoManager.stopCapturing();
    }
  }

  /** Forget the open gesture: undo, redo and a refused journal are boundaries. */
  reset(): void {
    // Interrupted delivery cuts an open group. A later write must start a
    // reversible step, even when the host keeps the same handle open.
    if (this.pinned !== undefined) this.undoManager.undoStack.at(-1)?.meta.delete(this.hostGroup);
    this.finishCapture();
    this.previous = undefined;
    this.gestureItem = undefined;
  }

  /**
   * A local journal was refused or threw. That ends an editor gesture. A pinned group stays:
   * its earlier writes are still in the item it collects, and the merge check above admits a
   * later write only while that item is on top of the stack.
   */
  refused(): void {
    if (this.pinned === undefined) this.reset();
  }

  /** Open a host undo group. Its first write starts a new item, however recent the last one. */
  pin(group: HistoryGroup): void {
    this.undoManager.stopCapturing();
    this.reset();
    this.pinned = group;
  }

  /** Close the host undo group. The next local write starts a new item. */
  unpin(): void {
    this.pinned = undefined;
    this.reset();
    this.undoManager.stopCapturing();
  }
}

/** Undo and redo create new CRDT stack items; keep their logical identities stable. */
function bindHistoryPosition(
  owner: object,
  manager: Y.UndoManager,
  reset: () => void,
  revisionIdentity?: (id: string) => string
): Pop {
  const tokens = new WeakMap<StackItem, object>();
  const token = (item: StackItem): object => {
    let value = tokens.get(item);
    if (!value) tokens.set(item, (value = {}));
    return value;
  };
  let stepped: object | null = null;
  const onPopped: Pop = ({ stackItem, type }) => {
    // Yjs passes over a step with nothing left to reverse, so this need not be the top one.
    stepped = token(stackItem);
    const counterpart = (type === 'undo' ? manager.redoStack : manager.undoStack).at(-1);
    if (counterpart) tokens.set(counterpart, token(stackItem));
  };
  manager.on('stack-item-popped', onPopped);
  registerUndoHistoryPosition(owner, {
    ...(revisionIdentity ? { revisionIdentity } : {}),
    current: () => {
      const top = manager.undoStack.at(-1);
      return top ? token(top) : null;
    },
    takeStepped: () => {
      const moved = stepped;
      stepped = null;
      return moved;
    },
    split: () => {
      reset();
      manager.stopCapturing();
      manager.clear(false, true);
    },
  });
  return onPopped;
}
