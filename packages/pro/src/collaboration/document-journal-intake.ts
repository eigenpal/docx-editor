/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The journals of an editor on their way to shared state. Split out of `document-session.ts`.

import { runAll } from './run-all.ts';
import type { CollaborationFailure } from '@docx-editor.dev/core/collaboration';
import type {
  CanonicalPrimitiveJournal,
  CollaborationDocumentPort,
} from '@docx-editor.dev/core/collaboration/replication';

/** Why shared state does not take an edit that the editor committed. */
export interface JournalRefusal {
  readonly failure: CollaborationFailure;
  /** The edit waits for an update of a peer. */
  readonly transient?: boolean;
}

export interface JournalIntakeDeps {
  readonly port: () => CollaborationDocumentPort | null;
  /** Write one journal to shared state. */
  readonly write: (
    journal: CanonicalPrimitiveJournal,
    port: CollaborationDocumentPort,
    written: () => void
  ) => JournalRefusal | null;
  /** Give the editor shared state as it is, without the edit. */
  readonly refuse: (refusal: JournalRefusal) => void;
  /** Keep an edit that the editor committed but the room never received. */
  readonly preserveDraft: () => void;
  /** Bring the edit to the room, and tell the host. */
  readonly settle: () => void;
}

export class JournalIntake {
  /** Edits made while another one is written: a custom blob reader can run host code. */
  private readonly held: ((written: () => void) => JournalRefusal | null)[] = [];
  private isWriting = false;
  private abandoning = false;

  constructor(private readonly deps: JournalIntakeDeps) {}

  /** Whether one journal is partly in shared state. */
  get writing(): boolean {
    return this.isWriting;
  }

  /** Whether the editor has an edit that shared state does not have. */
  pending(): boolean {
    return this.writing || (this.deps.port()?.hasPendingJournals() ?? false);
  }

  /**
   * Call `listener` when the editor has no such edit any more. An edit that ends without a
   * journal does not come here. A port that cannot tell its end is asked once, after the call
   * that runs now.
   */
  afterEdit(listener: () => void): void {
    const port = this.deps.port();
    if (port?.afterPendingJournals && port.hasPendingJournals()) {
      port.afterPendingJournals(listener);
    } else {
      queueMicrotask(() => {
        if (!this.pending()) listener();
      });
    }
  }

  take(journal: CanonicalPrimitiveJournal, port: CollaborationDocumentPort): void {
    if (this.abandoning) {
      this.abandoning = port.hasPendingJournals();
      return;
    }
    this.held.push((written) => this.deps.write(journal, port, written));
    if (this.writing) return;
    let refusal: JournalRefusal | null = null;
    let committed = false;
    const written = () => {
      committed = true;
    };
    let failed: { error: unknown } | undefined;
    this.isWriting = true;
    try {
      while (!refusal && this.held.length > 0) {
        committed = false;
        refusal = this.held.shift()!(written);
      }
    } catch (error) {
      // The editor committed before the reader ran. Only a completed write with no
      // queued successor can survive a refresh from the room.
      if (committed && this.held.length === 0) throw error;
      failed = { error };
    } finally {
      this.held.length = 0;
      this.isWriting = false;
    }
    if (failed) {
      // Notify after leaving the write. A failing status listener must not hide the cause.
      return runAll(() => {
        throw failed.error;
      }, this.deps.preserveDraft);
    }
    if (refusal) this.deps.refuse(refusal);
    this.deps.settle();
  }

  /**
   * The editor is about to take shared state back. That also takes back the edits whose
   * journals are still to come. To write those would push content to the room that this author
   * cannot see. The status reports the loss.
   */
  abandon(): void {
    this.abandoning = this.pending();
  }
}
