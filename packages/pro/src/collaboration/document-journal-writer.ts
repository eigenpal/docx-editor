/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { removingStoryParts } from './document/history-removed-content.ts';
import { projectTypingOrJournal } from './document/projected-journal.ts';
import { publishOutsideUndo } from './document-outside-undo.ts';
import { prepareMemberRootJournal } from './document/prepare-member-root-journal.ts';
import { viewRenamesPlan } from './document/paragraph-text-drift.ts';
import { sharedClipboardMove } from './document/paragraph-text-cut-moves.ts';
import { collectJournalBlobs, putJournalBlobs } from './document-session-blobs.ts';
import { journalSplitCuts } from './document/journal-split-cuts.ts';
import { prepareOpaqueJournal, writeOpaqueParts } from './document-opaque-journal.ts';
import { keepShownOrders, shownOrdersBefore } from './document/split-sibling-pin.ts';
import type * as Y from 'yjs';
import type {
  CollaborationFailure,
  CollaborationFailureCode,
} from '@docx-editor.dev/core/collaboration';
import type {
  CanonicalPrimitiveJournal,
  CollaborationDocumentPort,
} from '@docx-editor.dev/core/collaboration/replication';
import {
  applyPrimitiveJournal,
  type DocumentRegistry,
  type PackageMaterializer,
} from './document/index.ts';
import { awaitingUpdates } from './document/yjs-items.ts';
import type { JournalRefusal } from './document-journal-intake.ts';
import type { LogicalIdentityMap } from './document-identity.ts';
import type { SharedBlobStore } from './shared-blob-store.ts';
import type { HistoryDelivery } from './document/history-delivery.ts';
import type { HistorySelection } from './document-history-selection.ts';
import type { RefusalStreak } from './document-session-heal.ts';

/** Publish a committed editor change and capture the corresponding undo step. */
export class JournalWriter {
  constructor(
    private readonly registry: DocumentRegistry,
    private readonly materializer: PackageMaterializer,
    private readonly identityMap: LogicalIdentityMap,
    private readonly blobs: SharedBlobStore,
    private readonly undoManager: Y.UndoManager,
    private readonly localOrigin: object,
    private readonly historySelections: HistorySelection,
    private readonly delivery: HistoryDelivery,
    private readonly refusals: RefusalStreak,
    private readonly canWriteSharedState: () => boolean,
    private readonly realign: () => void
  ) {}
  /** Write one journal to shared state. */
  applyJournal(
    journal: CanonicalPrimitiveJournal,
    port: CollaborationDocumentPort,
    written: () => void
  ): JournalRefusal | null {
    // Custom ports and headless stores can publish without the editor's operation gate.
    // Enforce admission here too, before minting identities or publishing document/blob data.
    if (!this.canWriteSharedState()) return null;
    const prepared = prepareOpaqueJournal(port, this.registry, this.identityMap.translate(journal));
    if ('code' in prepared) return { failure: prepared };
    const { translated, opaque } = prepared;
    const resolve = (id: string) => this.identityMap.resolve(id);
    const { cuts, joins } = journalSplitCuts(journal, this.materializer, resolve);
    const memberRefusal = prepareMemberRootJournal(this.materializer, translated, () =>
      awaitingUpdates(this.registry.doc)
    );
    if (memberRefusal) return memberRefusal;
    // After the member refresh: drift it notes belongs to earlier journals, not this one.
    this.registry.inline.takeDrift();
    const projected = projectTypingOrJournal(this.registry, translated, this.materializer);
    if (!projected.ok) return { failure: failureOf(projected) };
    const shared = projected.journal;
    const blobs = collectJournalBlobs(port, journal);
    if (blobs !== null && blobs.ok === false) return blobs;
    // A custom blob reader can run host code; recheck after that callback before writing.
    if (!this.canWriteSharedState()) return null;
    let transient = false;
    this.historySelections.noteBefore();
    const orders = shownOrdersBefore(this.registry, shared);
    const listed = projected.listed ?? 0;
    const edit = listed > 0 ? { ...shared, effects: shared.effects.slice(listed) } : shared;
    const publish = () => {
      // Split proposals go where they show first, outside undo (`ProjectedJournal.listed`):
      // an undo of this edit must not put them back after another participant edited them.
      // That listing is its own transaction, so it stays when the edit is then refused; it
      // changes only where the proposals are listed, not what any participant sees.
      const placed =
        listed > 0
          ? publishOutsideUndo(this.undoManager, this.localOrigin, () =>
              this.registry.doc.transact(
                () =>
                  applyPrimitiveJournal(
                    this.registry,
                    { effects: shared.effects.slice(0, listed) },
                    null
                  ),
                this.localOrigin
              )
            )
          : null;
      if (placed && !placed.ok) {
        return {
          code: placed.code as CollaborationFailureCode,
          ...(placed.detail ? { detail: placed.detail } : {}),
        };
      }
      const failed = this.registry.doc.transact((transaction): CollaborationFailure | null => {
        if (blobs !== null) {
          const published = putJournalBlobs(this.blobs, blobs.payloads);
          if (published !== null) return published;
        }
        removingStoryParts(transaction, this.registry, this.materializer, edit);
        const result = applyPrimitiveJournal(
          this.registry,
          edit,
          projected.plan,
          projected.typed,
          cuts,
          sharedClipboardMove(journal, resolve),
          joins
        );
        if (result.ok && opaque) writeOpaqueParts(this.registry, opaque.entries);
        if (!result.ok) {
          transient = result.transient === true;
          return {
            code: result.code as CollaborationFailureCode,
            ...(result.detail ? { detail: result.detail } : {}),
          };
        }
        written();
        return null;
      }, this.localOrigin);
      // The blocks the edit left show where the author saw them (`split-sibling-pin.ts`).
      if (failed === null)
        keepShownOrders(this.registry, this.registry.doc, this.localOrigin, orders);
      return failed;
    };
    const failure = this.delivery.capture(journal, publish);
    if (failure) return { failure, transient };
    this.refusals.published();
    // Shared state can show this edit differently from the tree the editor computed: an ID
    // another paragraph also holds, text that follows a move. Take what shared state shows.
    // Typing only splices text, which renames nothing; any other edit can.
    // A part written whole reads back with its own IDs and bindings: the editor takes it.
    if (
      opaque !== null ||
      this.registry.inline.takeDrift() ||
      (journal.effects.some((effect) => effect.kind !== 'spliceText') &&
        viewRenamesPlan(this.registry, projected.plan))
    ) {
      this.realign();
    }
    return null;
  }
}
const failureOf = (refused: { code: string; detail?: string }): CollaborationFailure => ({
  code: refused.code as CollaborationFailureCode,
  ...(refused.detail ? { detail: refused.detail } : {}),
});
