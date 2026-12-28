/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// When a session's journals reach shared state. Split out of `document-session.ts`.
//
// A journal's positions are those of the editor's document when it was made. The editor and
// shared state must therefore show the same document, apart from the journals on their way, so
// the room's changes wait until the last of those arrived (`holdRoomWhile`).
//
// A journal is written alone. A listener can edit again while Yjs still reports an earlier
// change, and what the session read of shared state then does not have that change yet.
//
// An edit is accepted when its journal arrives here. What the host does before the journal is
// written, such as a disconnect or the end of the session, does not take the edit back.

import type * as Y from 'yjs';
import type { HistoryGroup } from '@docx-editor.dev/core/store';
import type {
  CanonicalPrimitiveJournal,
  CollaborationDocumentPort,
} from '@docx-editor.dev/core/collaboration/replication';
import { catchUp, holdRoomWhile } from './compact/bridge.ts';

/** An edit on its way, with what the session knew when it was made. */
export interface HeldJournal {
  readonly journal: CanonicalPrimitiveJournal;
  /** The editor that made it. */
  readonly port: CollaborationDocumentPort;
  /** Whether the session took edits then. */
  readonly accepted: boolean;
  /** The undo group that was open then. */
  readonly undoGroup: HistoryGroup | undefined;
}

export interface JournalIntakeDeps {
  readonly ydoc: Y.Doc;
  readonly port: () => CollaborationDocumentPort | null;
  /** Whether the session runs a step of its own: an install, an undo or a redo. */
  readonly busy: () => boolean;
  /** Write one journal to shared state. Returns whether that shows the edit differently. */
  readonly publish: (held: HeldJournal) => boolean;
  /** Give the editor what shared state shows. */
  readonly install: () => void;
}

export class JournalIntake {
  /** Journals that wait for the session or for Yjs, in the order of their edits. */
  private readonly held: HeldJournal[] = [];
  private draining = false;
  private abandoning = false;
  /** Shared state shows an edit differently, and the editor did not take that yet. */
  private drifted = false;
  private finish: (() => void) | null = null;

  constructor(private readonly deps: JournalIntakeDeps) {
    holdRoomWhile(deps.ydoc, () => !this.idle());
    deps.ydoc.on('afterAllTransactions', this.drain);
  }

  /** Run `finish` when shared state has every edit that arrived here, and nothing else runs. */
  close(finish: () => void): void {
    this.finish = finish;
    this.drain();
  }

  /** Whether no change is on its way: the editor and shared state show the same document. */
  idle(): boolean {
    return this.settled() && !this.pending();
  }

  /** Whether an install would take away an edit that is not in shared state yet. */
  pending(): boolean {
    return this.held.length > 0 || this.deps.port()?.hasPendingJournals() === true;
  }

  /** Whether the editor takes shared state later, with the last edit that is on its way. */
  postponesInstall(): boolean {
    if (!this.pending()) return false;
    this.drifted = true;
    return true;
  }

  /** Whether shared state shows every change, and the session runs no step of its own. */
  private settled(): boolean {
    return this.deps.ydoc._transactionCleanups.length === 0 && !this.deps.busy();
  }

  receive(held: HeldJournal): void {
    if (this.abandoning) {
      this.abandoning = this.pending();
      return;
    }
    // Never dropped: the edit would stay on this replica alone, and the status would be `ready`.
    this.held.push(held);
    this.drain();
  }

  /**
   * The editor and shared state no longer agree, and the editor is about to take shared state
   * back. That also takes back the edits that did not arrive yet: to write those would push
   * content to the room that this author cannot see, or to a place that moved. The status
   * reports the loss. An edit that the editor makes after this stays.
   */
  abandon(): void {
    this.held.length = 0;
    this.drifted = false;
    this.abandoning = this.pending();
    this.deps.port()?.flushPendingJournals();
  }

  /**
   * Write the journals that wait, once nothing is in their way. Each was made against the tree
   * the editor has here, with the journals before it, and the room's changes wait until this
   * returns.
   */
  readonly drain = (): void => {
    if (this.draining || !this.settled()) return;
    this.draining = true;
    let failure: { readonly error: unknown } | null = null;
    while (this.held.length > 0) {
      try {
        this.apply(this.held.shift()!);
      } catch (error) {
        // A host's listener threw. The edits after this one still have to reach the room.
        failure ??= { error };
      }
    }
    this.draining = false;
    const { finish } = this;
    this.finish = null;
    finish?.();
    catchUp(this.deps.ydoc);
    if (failure) throw failure.error;
  };

  private apply(held: HeldJournal): void {
    if (this.deps.publish(held)) this.drifted = true;
    if (!this.drifted || this.pending()) return;
    this.drifted = false;
    this.deps.install();
  }
}
