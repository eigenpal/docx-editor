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

import type * as Y from 'yjs';
import type {
  CanonicalPrimitiveJournal,
  CollaborationDocumentPort,
} from '@docx-editor.dev/core/collaboration/replication';
import { catchUp, holdRoomWhile } from './compact/bridge.ts';

export interface JournalIntakeDeps {
  readonly ydoc: Y.Doc;
  readonly port: () => CollaborationDocumentPort | null;
  readonly destroyed: () => boolean;
  /** Whether the editor is taking what shared state shows. */
  readonly installing: () => boolean;
  /** Write one journal to shared state. Returns whether that shows the edit differently. */
  readonly publish: (journal: CanonicalPrimitiveJournal) => boolean;
  /** Give the editor what shared state shows. */
  readonly install: () => void;
}

export class JournalIntake {
  /** Journals that wait for an install or for Yjs, in the order of their edits. */
  private readonly held: CanonicalPrimitiveJournal[] = [];
  private draining = false;
  private abandoning = false;
  /** Shared state shows an edit differently, and the editor did not take that yet. */
  private drifted = false;

  constructor(private readonly deps: JournalIntakeDeps) {
    holdRoomWhile(deps.ydoc, () => !this.idle());
    deps.ydoc.on('afterAllTransactions', this.drain);
  }

  close(): void {
    this.deps.ydoc.off('afterAllTransactions', this.drain);
  }

  /** Whether no change is on its way: the editor and shared state show the same document. */
  idle(): boolean {
    return this.settled() && !this.pending();
  }

  /** Whether an install would take away an edit that is not in shared state yet. */
  private pending(): boolean {
    return this.held.length > 0 || this.deps.port()?.hasPendingJournals() === true;
  }

  /** Whether the editor takes shared state later, with the last edit that is on its way. */
  postponesInstall(): boolean {
    if (!this.pending()) return false;
    this.drifted = true;
    return true;
  }

  /** Whether shared state shows every change, and the editor takes none of them now. */
  private settled(): boolean {
    return this.deps.ydoc._transactionCleanups.length === 0 && !this.deps.installing();
  }

  receive(journal: CanonicalPrimitiveJournal): void {
    if (this.deps.destroyed()) return;
    if (this.abandoning) {
      this.abandoning = this.pending();
      return;
    }
    // Never dropped: the edit would stay on this replica alone, and the status would be `ready`.
    this.held.push(journal);
    this.drain();
  }

  /**
   * An edit was refused, and the editor is about to take shared state back. That also takes
   * back the edits whose journals did not arrive yet: to apply those would push content to the
   * room that this author cannot see. The refusal status reports the loss.
   */
  abandon(): void {
    this.held.length = 0;
    this.drifted = false;
    this.abandoning = this.pending();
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
    try {
      while (this.held.length > 0) {
        const journal = this.held.shift()!;
        if (this.deps.destroyed()) continue;
        try {
          this.apply(journal);
        } catch (error) {
          // A host's listener threw. The edits after this one still have to reach the room.
          failure ??= { error };
        }
      }
    } finally {
      this.draining = false;
      catchUp(this.deps.ydoc);
    }
    if (failure) throw failure.error;
  };

  private apply(journal: CanonicalPrimitiveJournal): void {
    if (this.deps.publish(journal)) this.drifted = true;
    if (!this.drifted || this.pending()) return;
    this.drifted = false;
    this.deps.install();
  }
}
