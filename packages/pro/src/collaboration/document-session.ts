/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Full-document collaboration over the canonical primitive journal.
 *
 * Local direction: the canonical store commits, emits ONE journal, and the journal is applied
 * to shared state in one Yjs transaction. Remote direction: a shared-state change materializes
 * one canonical package, which the port publishes as one revision. The two never chase each
 * other, because a remote publication deliberately emits no journal.
 *
 * Listeners of the host can edit, undo, unmount the editor or end the session. They run only
 * in `settle`, when shared state has every edit of the editor and is complete, so each of
 * these is done when its call returns.
 */

import { editWaits } from './document/journal.ts';
import { awaitingUpdates } from './document/yjs-items.ts';
import {
  canRedoStep,
  reconcileTombstones,
  prepareUndoStep,
  repairRestored,
  stepHistory,
} from './document/history-undone.ts';
import { hasReplyOfOthers } from './document/undo-replied-comment.ts';
import { markingRestoresFirst, whileMarkingRestores } from './document/paragraph-text-restore.ts';
import { HistoryDelivery } from './document/history-delivery.ts';
import { OpeningView, bytesOnRead, wroteDocument } from './document-opening-view.ts';
import { HistoryGroupCapture } from './document/history-group-capture.ts';
import * as Y from 'yjs';
import type { Awareness } from 'y-protocols/awareness';
import {
  ORIGIN_IDS,
  type OoxmlPackage,
  type StoryScope,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import type {
  CollaborationFailure,
  CollaborationFailureCode,
  CollaborationIdentity,
  CollaborationLocalSelection,
  CollaborationParticipant,
  CollaborationRemoteSelection,
  CollaborationStatus,
  CollaborationSelectionMove,
  CollaborationStatusSnapshot,
} from '@docx-editor.dev/core/collaboration';
import type { CollaborationDocumentPort } from '@docx-editor.dev/core/collaboration/replication';
import { createCollaborationStatusTracker } from '@docx-editor.dev/core/collaboration';
import { DocumentRegistry, PackageMaterializer } from './document/index.ts';
import { healTargetOf, RefusalStreak, type HealTarget } from './document-session-heal.ts';
import { HistorySelection } from './document-history-selection.ts';
import { startAttachWatchdog } from './document-session-watchdog.ts';
import { RemoteSelectionResolver } from './document-remote-selections.ts';
import { bindSession, catchUp, nextClockOf, roomFailure, sharedMetaOf } from './compact/bridge.ts';
import { droppedContentDetail, packageVersionFailure } from './document/schema.ts';
import type { SharedBlobStore } from './shared-blob-store.ts';
import { observeSeedRecords } from './document-bootstrap.ts';
import type { LogicalIdentityMap } from './document-identity.ts';
import { CaretAnchors } from './document-caret-anchors.ts';
import { EditWait } from './document-edit-wait.ts';
import { JournalWriter } from './document-journal-writer.ts';
import { JournalIntake, type JournalRefusal } from './document-journal-intake.ts';
import { resourceUsageOf, type CollaborationResourceUsage } from './resource-usage.ts';
import { PressureWatches, limitFailure, type PressureArgs } from './resource-pressure.ts';
import {
  AWARENESS_FIELD,
  encodeSelection,
  localAwarenessPayload,
  awarenessParticipants,
  updatedIdentity,
  type EncodedSelection,
} from './document-awareness.ts';
import { CollaborationSchemaError } from './errors.ts';
import { admitsEdit } from './room-upgrade.ts';
import { runAll } from './run-all.ts';
import type { CollaborationHandle, CollaborationIdentityUpdate } from './types.ts';
import type { DocumentCollaborationSession } from './document-session-contract.ts';
import { UndoGroups, type CollaborationUndoGroup } from './document-undo-group.ts';
import { returnKeptValues } from './document/control-decision-return.ts';
import { showCrossedPrompts } from './document/control-crossed-deletions.ts';
import { returnShownValues } from './document/control-value-attributes.ts';
import { collapseControlValues } from './document/control-value-copies.ts';
import { collapseRepeatedResults } from './document/field-result-copies.ts';
import { keepMovedPictures, noteTakenPictures } from './document/moved-pictures.ts';
import type { CreateDocumentCollaborationOptions } from './document-session-options.ts';
import { createDocumentReplica, type DocumentSessionParts } from './document-replica.ts';

/**
 * Local journals inside this window share one actor undo item: one typing run, not the whole
 * paragraph a user types without a long pause. This is the `Y.UndoManager` default.
 */
const UNDO_CAPTURE_TIMEOUT_MS = 500;
export { ATTACH_WATCHDOG_MS_FOR_TESTS } from './document-session-watchdog.ts';

class DocumentSession implements DocumentCollaborationSession {
  readonly documentId: string;
  readonly sessionId: string;
  private currentIdentity: CollaborationIdentity;
  private currentSelection: EncodedSelection | undefined;
  private attachWatchdog: ReturnType<typeof setTimeout> | null = null;
  private readonly statusState = createCollaborationStatusTracker();
  private readonly statusListeners = new Set<
    (status: CollaborationStatus, reason?: CollaborationFailureCode, detail?: string) => void
  >();
  private readonly selectionListeners = new Set<
    (selections: readonly CollaborationRemoteSelection[]) => void
  >();
  private readonly participantListeners = new Set<
    (participants: readonly CollaborationParticipant[]) => void
  >();
  private readonly localOrigin = Object.freeze({ kind: 'docx-document-local' });
  private readonly caretAnchors: CaretAnchors;
  readonly anchorRetainedRange: CaretAnchors['retain'];
  private readonly openingView: OpeningView;
  readonly openingPackage: OpeningView['read'];
  readonly wroteDocument = wroteDocument;
  private readonly delivery: HistoryDelivery;
  private readonly editWait: EditWait;
  private readonly undoManager: Y.UndoManager;
  private port: CollaborationDocumentPort | null = null;
  private detachPort: (() => void) | null = null;
  /** Shared state changed, and the editor does not show that yet. */
  private viewStale = false;
  /** The editor is taking shared state. Its subscribers run when it has it. */
  private installing = 0;
  private attaching = 0;
  private steppingHistory = false;
  private readonly journals: JournalIntake;
  /** Failures that shared state reported while it changed. */
  private readonly dueFailures: CollaborationFailure[] = [];
  /** The last publish waited for a held-back update and left the editor behind shared state. */
  private viewWaiting = false;
  /**
   * A full rebuild that the editor refused while shared state waited for a held-back update.
   * Until that update arrives, another full rebuild reads the same incomplete state, so a
   * refused view waits for it instead of rebuilding the whole document on every update.
   */
  private fullRefusedWhileWaiting = false;
  /** Where a degraded session returns on its next clean remote apply; null when terminal. */
  private healTo: HealTarget | null = null;
  private readonly historySelections: HistorySelection;
  private readonly remoteSelectionResolver = new RemoteSelectionResolver();
  private remoteCounter = 0;
  private destroyed = false;
  private readonly pressure = new PressureWatches();
  private readonly refusals = new RefusalStreak();
  private readonly historyGroups: HistoryGroupCapture;
  private readonly undoGroups: UndoGroups;
  private readonly stopBlobWatch: () => void;
  private readonly stopSeedWatch: () => void;

  constructor(
    private readonly ydoc: Y.Doc,
    private readonly awareness: Awareness,
    documentId: string,
    sessionId: string,
    identity: CollaborationIdentity,
    private readonly registry: DocumentRegistry,
    private readonly materializer: PackageMaterializer,
    private readonly identityMap: LogicalIdentityMap,
    private readonly blobs: SharedBlobStore,
    attachWatchdogMs: number,
    readonly offlineEditing: boolean,
    joined: OoxmlPackage
  ) {
    this.documentId = documentId;
    this.sessionId = sessionId;
    this.currentIdentity = identity;
    this.undoManager = new Y.UndoManager([...registry.trackedTypes()], {
      trackedOrigins: new Set([this.localOrigin]),
      captureTimeout: UNDO_CAPTURE_TIMEOUT_MS,
      captureTransaction: (tx) => this.historyGroups.prepareCapture(tx),
      deleteFilter: markingRestoresFirst(ydoc, registry.undoDeleteFilter()),
    });
    this.historyGroups = new HistoryGroupCapture(this.undoManager, this, identityMap);
    this.delivery = new HistoryDelivery(
      this.undoManager,
      this.historyGroups,
      this.localOrigin,
      (detail) => this.setStatus('error', 'remote-apply-failed', detail),
      (full, local) => this.publishSharedToPort(full, local),
      (local) => {
        this.registry.rebuildDerivedIndexes();
        if (this.port) this.publishSharedToPort(true, local);
        else this.materializer.rebuildFull();
      }
    );
    this.undoGroups = new UndoGroups(this.historyGroups, () => this.flushPendingJournals());
    this.historySelections = new HistorySelection(
      this.undoManager,
      (id) => this.port?.paragraphByStableId(id)?.text ?? null,
      (paragraphId, character) => this.caretAnchors.findStable(paragraphId, character)
    );
    const writer = new JournalWriter(
      registry,
      materializer,
      identityMap,
      blobs,
      this.undoManager,
      this.localOrigin,
      this.historySelections,
      this.delivery,
      this.refusals,
      () => this.canWriteSharedState(),
      () => {
        this.viewStale = true;
      }
    );
    this.journals = new JournalIntake({
      port: () => this.port,
      write: (journal, port, written) => writer.applyJournal(journal, port, written),
      refuse: (refusal) => this.refuseLocalJournal(refusal),
      preserveDraft: () => this.delivery.preserveDraft(),
      settle: () => this.settle(true),
    });
    this.editWait = new EditWait({
      ydoc,
      viewWaiting: () => this.viewWaiting,
      nodeWaits: (nodeId) => editWaits(registry, this.identityMap.resolve(nodeId)),
      publish: (waiting) => this.statusState.setWaiting(waiting) && this.notifyStatus(),
    });
    this.caretAnchors = new CaretAnchors({
      registry,
      port: () => this.port,
      logicalIdOf: (nodeId) => this.identityMap.resolve(nodeId),
      embedOf: (id) => materializer.builtNode(id),
      viewIsCurrent: () => !this.viewWaiting,
    });
    this.anchorRetainedRange = this.caretAnchors.retain;
    this.openingView = new OpeningView(registry, blobs, materializer, joined);
    this.openingPackage = this.openingView.read;
    ydoc.on('beforeTransaction', this.onBeforeYjsTransaction);
    ydoc.on('afterTransaction', this.onYjsTransaction);
    ydoc.on('afterAllTransactions', this.onYjsSettled);
    bindSession(
      ydoc,
      () => this.steppingHistory || this.journals.pending(),
      (listener) => this.journals.afterEdit(listener)
    );
    awareness.on('change', this.onAwarenessChange);
    this.stopBlobWatch = blobs.observeChanges((digests) => {
      const poisoned = blobs.verifyNow(digests);
      if (poisoned) this.dueFailures.push({ code: 'blob-digest-mismatch', detail: poisoned });
    });
    this.publishAwareness();
    this.setStatus('ready');
    // A second seed record means two seed transactions merged: every paragraph exists twice
    // and no client can pick one side. Terminal by design — every replica that observes the
    // merged array reports the same code, with no repair attempt.
    this.stopSeedWatch = observeSeedRecords(ydoc, () => {
      this.dueFailures.push({ code: 'concurrent-seed' });
    });
    this.reportFailures();
    this.attachWatchdog = startAttachWatchdog(this.documentId, attachWatchdogMs, () => {
      this.attachWatchdog = null;
      return this.destroyed || this.port !== null;
    });
  }

  get identity(): CollaborationIdentity {
    return this.currentIdentity;
  }

  private clearAttachWatchdog(): void {
    if (this.attachWatchdog === null) return;
    clearTimeout(this.attachWatchdog);
    this.attachWatchdog = null;
  }

  status(): CollaborationStatus {
    return this.statusState.status();
  }

  statusSnapshot(): CollaborationStatusSnapshot {
    return this.statusState.snapshot();
  }

  resourceUsage(): CollaborationResourceUsage {
    return resourceUsageOf(this.registry, this.blobs);
  }

  subscribeResourcePressure(...args: PressureArgs): () => void {
    return this.pressure.watch(this.registry, this.blobs, ...args);
  }

  subscribeStatus(
    listener: (
      status: CollaborationStatus,
      reason?: CollaborationFailureCode,
      detail?: string
    ) => void
  ): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  setTransportStatus(
    status: 'ready' | 'disconnected' | 'error',
    reason?: CollaborationFailureCode,
    detail?: string
  ): void {
    if (this.destroyed) return;
    // A provider can clear this replica's presence when it disconnects: y-webrtc removes the
    // local awareness state. A reconnect publishes it again, with the last selection.
    if (status === 'ready' && this.awareness.getLocalState() === null) {
      this.publishAwareness(this.currentSelection, true);
    }
    if (this.statusState.status() === 'error' && status !== 'error') {
      // A degraded session tracks the transport, so healing restores the connection's state.
      // A reconnect is also a chance to heal: the update that failed may have been the last
      // one a peer sent, and its sync can have filled the gap without a new transaction here.
      if (this.healTo !== null) {
        this.healTo = { status, code: reason, detail };
        this.viewStale = true;
        this.settle();
      }
      return;
    }
    if (reason !== undefined) {
      this.setStatus(status, reason, detail);
      return;
    }
    this.setStatus(status);
  }

  get attached(): boolean {
    return this.port !== null && !this.attaching;
  }

  attach(port: CollaborationDocumentPort): () => void {
    // Hosts call this from a layout effect. A throw unmounts the editor instead of
    // leaving it mounted on the degraded status the host already renders.
    const refused = this.refuseAttach(port);
    if (refused) return refused;
    this.clearAttachWatchdog();
    // An editor shows undo state to its user, which an open group would leave wrong.
    if (port.interactive === true) this.undoGroups.close();
    this.port = port;
    const stopJournal = port.observePrimitiveJournal((journal) => {
      // A subscriber edits what the editor just took from shared state, so both are the same.
      if (this.installing > 0) this.heal();
      this.journals.take(journal, port);
    });
    const detach = () => {
      stopJournal();
      this.port = null;
      this.detachPort = null;
    };
    this.detachPort = detach;
    // Subscribers of the editor hear of the document it takes here, and can edit it.
    this.viewStale = true;
    this.attaching++;
    try {
      this.settle(false, true);
    } finally {
      this.attaching--;
    }
    return () => {
      if (this.detachPort === detach) this.flushPendingJournals();
      // A listener can unmount the editor too, and mount another one.
      if (this.detachPort !== detach) return;
      detach();
      // No editor shows this session any more, so its caret leaves every peer's screen. The
      // participant entry stays: the room is still open.
      if (this.currentSelection) this.publishAwareness();
    };
  }

  /** Return a no-op detach when this replica cannot accept a port. Never throw. */
  private refuseAttach(port: CollaborationDocumentPort): (() => void) | null {
    if (this.destroyed) return () => {};
    if (this.port) {
      // Re-attaching the SAME port is the benign case a remount produces, and the live
      // attachment already observes it. A DIFFERENT port is not benign: this session observes
      // one journal, so that port would never publish a keystroke while the status still read
      // `ready`. Report it, because a silently unreplicated surface is the worse outcome.
      if (this.port !== port) this.setStatus('error', 'port-already-attached');
      return () => {};
    }
    if (port.documentId !== this.documentId) {
      this.setStatus('error', 'document-id-mismatch');
      return () => {};
    }
    return null;
  }

  /**
   * The one readiness rule for writing shared state from this replica.
   *
   * A journal applies to the local Y.Doc either way, so a `disconnected` replica can keep
   * editing, and its updates merge on reconnect as concurrent online edits do. A host can opt
   * out with `offlineEditing: false`. `initializing` and `error` refuse edits.
   */
  private hasCompatibleSharedSchema(): boolean {
    const failure = this.schemaFailure();
    if (!failure) return true;
    this.setStatus('error', failure.code, failure.detail);
    return false;
  }

  private schemaFailure() {
    return roomFailure(this.ydoc) ?? packageVersionFailure(sharedMetaOf(this.ydoc));
  }

  private canWriteSharedState(): boolean {
    if (this.destroyed || this.delivery.missedStart() || !this.hasCompatibleSharedSchema())
      return false;
    return admitsEdit(this.statusState.snapshot(), this.offlineEditing);
  }

  /** Every authorable mutation replicates, so only session readiness gates a write. */
  gateOperations(ops: readonly TreeDocOp[], _scope: StoryScope): CollaborationFailureCode | null {
    if (this.destroyed) return 'collaboration-session-destroyed';
    if (!this.canWriteSharedState()) return 'collaboration-session-not-ready';
    if (!this.attached) return 'collaboration-session-not-attached';
    // An edit that a held-back update would refuse after the commit waits for it instead.
    if (
      this.delivery.blocksEdit(ops, this.registry, this.identityMap) ||
      this.editWait.refuses(ops)
    )
      return 'collaboration-session-not-ready';
    return this.textLimitFailure(ops);
  }

  /**
   * Refuse an insert longer than one shared text admits, before the editor commits it.
   * Shared state refuses it too, but after the commit, where the edit only disappears in the
   * realign and its caller never learns why. Reads the operations alone, so a keystroke costs
   * nothing more.
   */
  private textLimitFailure(ops: readonly TreeDocOp[]): CollaborationFailureCode | null {
    const limit = this.registry.limits.maxTextLength;
    for (const op of ops) {
      if (op.op === 'insertText' && op.text.length > limit) return 'collaboration-text-limit';
    }
    return null;
  }

  // Undo and redo write shared state exactly as a keystroke does — Y.UndoManager reverses the
  // room's history and every peer applies the result — so they obey the same readiness rule
  // the operation gate applies. Without it a replica in terminal `error`, which the gate has
  // declared diverged and read-only, kept mutating the room through Ctrl+Z.
  // An open undo group refuses both: stepping history would take apart the step it collects.
  canUndo(): boolean {
    return (
      !this.undoGroups.isOpen &&
      this.canWriteSharedState() &&
      ((this.port?.hasPendingJournals() ?? false) || this.delivery.hasStep('undo'))
    );
  }

  canRedo(): boolean {
    return (
      !this.undoGroups.isOpen &&
      this.canWriteSharedState() &&
      this.delivery.hasStep('redo') &&
      canRedoStep(this.registry, this.undoManager, this.materializer)
    );
  }

  undo(): boolean {
    return this.popHistory('undo');
  }

  /** The selection the last undo or redo restored: the one its step was made from. */
  historySelection(): CollaborationLocalSelection | null {
    return this.historySelections.lastRestored();
  }

  redo(): boolean {
    return this.popHistory('redo');
  }

  beginUndoGroup(): CollaborationUndoGroup {
    return this.undoGroups.begin(
      () => this.destroyed,
      () => this.port?.interactive === true
    );
  }

  get undoGroupOpen(): boolean {
    return this.undoGroups.isOpen;
  }

  private popHistory(direction: 'undo' | 'redo'): boolean {
    if (this.undoGroups.isOpen || !this.canWriteSharedState()) return false;
    this.flushPendingJournals();
    // The last step is not known yet.
    if (this.journals.pending() || this.delivery.refreshing) return false;
    // The flush can refuse the queued journal and take this session to terminal `error`,
    // so the gate re-checks: undo must not write a room the session just diverged from.
    if (!this.canWriteSharedState()) return false;
    if (
      direction === 'redo'
        ? !this.canRedo()
        : !this.delivery.hasStep('undo') || !prepareUndoStep(this.registry, this.undoManager)
    )
      return false;
    this.historyGroups.reset();
    this.historySelections.noteBefore();
    this.historySelections.startPop();
    const from = nextClockOf(this.ydoc);
    this.registry.takeUnlisted();
    // A step can take several transactions. The editor and the room get the complete step.
    this.steppingHistory = true;
    try {
      this.delivery.runStep(() => {
        whileMarkingRestores(this.undoManager, from, () =>
          stepHistory(
            this.registry,
            this.undoManager,
            direction,
            (stepped) => repairRestored(this.registry, this.ydoc, from, stepped),
            (comments, since) => {
              const shown = this.materializer.current();
              return shown.ok && hasReplyOfOthers(this.registry, shown.package, comments, since);
            },
            (stackItem) => {
              this.historySelections.onPopped({ stackItem });
              this.historyGroups.onPopped?.({ stackItem, type: direction });
            }
          )
        );
        const { undoStack, redoStack } = this.undoManager;
        const back = (direction === 'undo' ? redoStack : undoStack).at(-1);
        if (back) this.showPrompts(back);
      });
    } finally {
      this.steppingHistory = false;
      this.viewStale = true;
      this.settle(true, true);
    }
    return true;
  }

  /**
   * Drain anything still queued.
   *
   * A commit publishes before `transact` returns, so this is a no-op on the ordinary path. It
   * stays public because headless hosts call it after every batch.
   */
  flushPendingJournals(): void {
    this.port?.flushPendingJournals();
    this.settle();
  }

  setLocalSelection(selection: CollaborationLocalSelection | null): void {
    if (this.destroyed) return;
    this.caretAnchors.track(selection);
    if (!selection) {
      this.historySelections.track(null);
      this.publishAwareness();
      return;
    }
    const { encoded, texts } = encodeSelection(
      selection,
      (paragraphId) => this.port?.paragraphByStableId(paragraphId)?.text,
      (point) => this.caretAnchors.characterOf(point)
    );
    this.historySelections.track(encoded, texts);
    this.publishAwareness(encoded);
  }

  participants(): readonly CollaborationParticipant[] {
    return awarenessParticipants(this.awareness);
  }

  subscribeParticipants(
    listener: (participants: readonly CollaborationParticipant[]) => void
  ): () => void {
    this.participantListeners.add(listener);
    return () => this.participantListeners.delete(listener);
  }

  remoteSelections(): readonly CollaborationRemoteSelection[] {
    return this.port
      ? this.remoteSelectionResolver.resolve(this.awareness, this.port, (paragraphId, character) =>
          this.caretAnchors.find(paragraphId, character)
        )
      : [];
  }

  subscribeRemoteSelections(
    listener: (selections: readonly CollaborationRemoteSelection[]) => void
  ): () => void {
    this.selectionListeners.add(listener);
    return () => this.selectionListeners.delete(listener);
  }

  setIdentity(update: CollaborationIdentityUpdate): void {
    if (this.destroyed) return;
    this.currentIdentity = updatedIdentity(this.currentIdentity, update);
    this.publishAwareness(this.currentSelection);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.clearAttachWatchdog();
    try {
      this.flushPendingJournals();
    } finally {
      this.end();
    }
  }

  /** The room has every edit, so nothing here waits: the host can release the room after it. */
  private end(): void {
    // A listener of the last change can end the session too.
    if (this.destroyed) return;
    this.destroyed = true;
    this.undoGroups.close();
    this.detachPort?.();
    this.pressure.stopAll();
    this.stopBlobWatch();
    this.stopSeedWatch();
    this.awareness.off('change', this.onAwarenessChange);
    this.ydoc.off('beforeTransaction', this.onBeforeYjsTransaction);
    this.ydoc.off('afterTransaction', this.onYjsTransaction);
    this.ydoc.off('afterAllTransactions', this.onYjsSettled);
    this.delivery.destroy();
    this.historySelections.destroy();
    this.undoManager.destroy();
    this.materializer.destroy();
    // The caller owns `ydoc` and can outlive this session, so the registry gives its
    // observers back — a leaked handler would keep paying on every later transaction.
    this.registry.destroy();
    runAll(
      // Withdraw only this session's presence. The host owns the awareness and may keep its own
      // fields on it; a hook that owns it destroys it, which removes the whole state.
      () => this.awareness.setLocalStateField(AWARENESS_FIELD, null),
      () => this.setStatus('destroyed'),
      () => {
        this.statusListeners.clear();
        this.selectionListeners.clear();
        this.participantListeners.clear();
      }
    );
  }

  private refuseLocalJournal({ failure: refusal, transient = false }: JournalRefusal): void {
    this.historyGroups.refused();
    this.undoManager.stopCapturing();
    // The status this replica held before the refusal. Recovery restores it, because a
    // realign repairs the DOCUMENT, not the transport: with offline editing on, the refused
    // journal arrived while `disconnected`, and recovering to `ready` would tell the host the
    // connection came back when only the tree did.
    const before = this.statusState.snapshot();
    // The local store already committed this edit, so leaving it would make this replica
    // silently different from the room. Shared state is the authority: take it back.
    // A refusal that waits on a peer's update is not evidence the next edit will fail too.
    this.refusals.refusedOne(transient);
    // Below the cap the realign is expected to succeed; if it cannot materialize yet, the
    // session degrades and heals like any remote failure rather than ending here.
    const heal = this.refusals.recoverable() ? healTargetOf(before) : null;
    this.journals.abandon();
    this.setStatus('error', refusal.code, refusal.detail, heal);
    // A refused edit says this view and shared state disagree, so the realign does not trust
    // the incremental view either: it rebuilds from shared state alone.
    this.viewStale = false;
    this.publishSharedToPort(true, true);
    // A realigned replica agrees with the room again, so it can keep editing. Staying in
    // `error` for one refusal would leave this author silently read-only for the life of the
    // room. Repeated refusals are a different case: they mean the next edit will refuse too,
    // so the session stops pretending it is healthy.
    const current = this.statusState.snapshot().reason;
    if (
      this.refusals.recoverable() &&
      this.statusState.status() === 'error' &&
      current !== undefined &&
      current.code === refusal.code &&
      current.detail === refusal.detail &&
      (before.status === 'ready' || before.status === 'disconnected')
    ) {
      this.setStatus(before.status, before.reason?.code, before.reason?.detail);
    }
  }

  /** Before a change from elsewhere, while shared state still holds what the editor shows. */
  private readonly onBeforeYjsTransaction = (transaction: Y.Transaction): void => {
    if (transaction.origin === this.localOrigin) this.caretAnchors.localChange();
    else this.caretAnchors.beforeChange();
  };

  remoteSelectionMove(): CollaborationSelectionMove | null {
    return this.caretAnchors.move();
  }

  private readonly onYjsTransaction = (transaction: Y.Transaction): void => {
    // The canonical store already holds a local commit. Its journal translates visible
    // positions before writing shared state, so no local materialization is necessary.
    if (transaction.origin !== this.localOrigin) this.viewStale = true;
    if (this.schemaFailure() || this.dueFailures.length > 0) return;
    noteTakenPictures(transaction, this.registry);
    if (admitsEdit(this.statusState.snapshot(), this.offlineEditing)) {
      reconcileTombstones(
        transaction,
        this.registry,
        this.undoManager,
        transaction.origin === this.localOrigin
      );
      collapseRepeatedResults(transaction, this.registry, this.undoManager);
      collapseControlValues(transaction, this.registry, this.undoManager);
      returnShownValues(transaction, this.registry);
      returnKeptValues(transaction, this.registry, this.undoManager);
      keepMovedPictures(transaction, this.registry);
      this.showPrompts(transaction);
    }
  };

  private showPrompts(cause: Y.Transaction | Y.UndoManager['undoStack'][number]): void {
    showCrossedPrompts(cause, this.registry, this.undoManager, {
      package: () => {
        const shown = this.materializer.current();
        return shown.ok ? shown.package : null;
      },
      mint: this.identityMap.fresh,
    });
  }

  private readonly onYjsSettled = (): void => this.settle();

  /**
   * Shared state changed and is complete: bring the change to the editor and to the room, and
   * tell the host. Each step can run listeners of the host. What one of them changes is
   * settled when its call returns, so a later step here can find nothing to do.
   */
  private settle(ownChange = false, immediate = false): void {
    if (this.destroyed || this.steppingHistory || this.journals.writing) return;
    runAll(
      () => this.reportFailures(),
      () => this.showSharedState(ownChange, immediate),
      () => this.delivery.sendRoomChanges(),
      // The room can refuse what it got.
      () => this.reportFailures(),
      () => catchUp(this.ydoc),
      () => this.pressure.check()
    );
  }

  private reportFailures(): void {
    if (!this.hasCompatibleSharedSchema()) return;
    for (const { code, detail } of this.dueFailures.splice(0))
      this.setStatus('error', code, detail);
  }

  /**
   * Give the editor what shared state shows. A journal has the positions of the tree at its
   * commit, so the editor keeps an edit that shared state does not have, and takes shared
   * state after it.
   */
  private showSharedState(ownChange: boolean, immediate: boolean): void {
    if (!this.viewStale || !this.port) return;
    if (this.journals.pending()) return this.journals.afterEdit(() => this.settle());
    this.viewStale = false;
    this.publishSharedToPort(false, ownChange, immediate);
  }

  private publishSharedToPort(full = false, ownChange = false, immediate = false): void {
    const port = this.port;
    if (!port || !this.delivery.beginInstall(full, ownChange, immediate)) return;
    try {
      if (!this.hasCompatibleSharedSchema()) return;
      const exceeded = limitFailure(this.registry, this.blobs);
      if (exceeded) {
        this.setStatus('error', exceeded.code, exceeded.detail);
        return;
      }
      // Shared state that waits for a held-back update is incomplete: a replaced attribute can
      // be gone before its new value arrives. The editor still follows it, so local edits
      // address what shared state holds, but a view that incompleteness breaks is skipped
      // rather than reported, and the update that completes it publishes again.
      const waiting = awaitingUpdates(this.ydoc);
      if (!waiting) this.fullRefusedWhileWaiting = false;
      const materialized = full ? this.materializer.rebuildFull() : this.materializer.current();
      // After materializing, because that is what reads the blobs and so what hashes them.
      const poisoned = this.blobs.poisonedDigest();
      if (poisoned) {
        this.setStatus('error', 'blob-digest-mismatch', poisoned);
        return;
      }
      this.viewWaiting = false;
      if (!materialized.ok) {
        if (waiting) this.viewWaiting = true;
        else this.degrade(materialized.code);
        return;
      }
      // The materializer repairs shared state it cannot express as a tree, and repair means
      // leaving something out. Dropping the issue list made that repair silent: a room could
      // converge on a document missing a peer's paragraph and still report `ready`. This does
      // not apply the package either, because rendering a document already known to be short
      // of content is the one outcome worse than refusing.
      const dropped = droppedContentDetail(materialized.issues);
      if (dropped) {
        if (waiting) this.viewWaiting = true;
        else this.degrade('materialize-dropped-content', dropped);
        return;
      }
      const apply = (pkg: OoxmlPackage) => {
        this.remoteCounter += 1;
        // Every node of this tree carries a logical ID, so no local mapping is live once a
        // subscriber of the editor hears of it. Keeping one would let a re-minted canonical ID
        // resolve to the wrong node.
        const restore = this.identityMap.reset();
        this.installing += 1;
        try {
          const applied = port.applyRemotePackage(pkg, {
            origin: ORIGIN_IDS.mutationRemote,
            actorId: ownChange ? this.currentIdentity.actorId : 'remote',
            operationId: `${this.sessionId}:remote:${this.remoteCounter}`,
          });
          if (!applied.ok || !applied.changed) restore();
          return applied;
        } finally {
          this.installing -= 1;
        }
      };
      let shown = materialized.package;
      let result = apply(shown);
      if (!result.ok && !(waiting && this.fullRefusedWhileWaiting)) {
        // The incremental view kept a subtree a concurrent edit invalidated. Rebuild the view
        // from shared state alone, as every replica would, before calling the room broken.
        const full = this.materializer.rebuildFull();
        if (full.ok && !droppedContentDetail(full.issues)) result = apply((shown = full.package));
        if (!result.ok && waiting) this.fullRefusedWhileWaiting = true;
      }
      if (!result.ok) {
        if (waiting) this.viewWaiting = true;
        else this.degrade('remote-apply-failed', result.reason);
        return;
      }
      // A subscriber can unmount the editor or end the session.
      if (this.port !== port) return;
      if (this.installing === 0) this.openingView.keep(shown);
      this.caretAnchors.afterPublish();
      this.heal();
    } catch (error) {
      // A read queued by the throwing listener cannot confirm recovery.
      // Keep the failure visible until the next successful install.
      this.delivery.cancelRefresh();
      this.degrade(
        error instanceof CollaborationSchemaError ? error.code : 'remote-apply-failed',
        error instanceof CollaborationSchemaError ? error.detail : undefined
      );
    } finally {
      this.delivery.endInstall();
      this.editWait.refresh();
      this.delivery.flushReads();
    }
  }

  /** The editor shows shared state again: take the status that a passing failure replaced. */
  private heal(): void {
    const heal = this.healTo;
    if (heal !== null) this.setStatus(heal.status, heal.code, heal.detail);
  }

  private readonly onAwarenessChange = (): void => {
    if (this.destroyed) return;
    const selections = this.remoteSelections();
    for (const listener of [...this.selectionListeners]) listener(selections);
    const participants = this.participants();
    for (const listener of [...this.participantListeners]) listener(participants);
  };

  private publishAwareness(selection?: EncodedSelection, rebuild = false): void {
    this.currentSelection = selection;
    const payload = localAwarenessPayload(this.identity, selection);
    // A field write does nothing while the local state is null, so presence stays withdrawn.
    // Only a reconnect (`setTransportStatus('ready')`) creates the state again.
    if (rebuild && this.awareness.getLocalState() === null) {
      this.awareness.setLocalState({ [AWARENESS_FIELD]: payload });
      return;
    }
    this.awareness.setLocalStateField(AWARENESS_FIELD, payload);
  }

  /**
   * A remote update this replica could not express yet. Yjs editors never stop on one: the
   * view keeps the last good document, and the next update usually completes what this one
   * started. So the session reports `error` (edits pause) but heals on the next clean apply.
   */
  private degrade(code: CollaborationFailureCode, detail?: string): void {
    this.setStatus('error', code, detail, this.healTo ?? healTargetOf(this.statusState.snapshot()));
  }

  /** `heal` arms healing for an `error`: the status the next clean update restores. */
  private setStatus(
    status: CollaborationStatus,
    code?: CollaborationFailureCode,
    detail?: string,
    heal: HealTarget | null = null
  ): void {
    // A listener can end the session while a step here still runs.
    if (this.destroyed && status !== 'destroyed') return;
    // Any other route into `error` is terminal; only a degrade or a refusal arms healing.
    this.healTo = status === 'error' ? heal : null;
    if (this.statusState.set(status, code, detail, this.healTo !== null)) this.notifyStatus();
  }

  private notifyStatus(): void {
    const snapshot = this.statusState.snapshot();
    for (const listener of [...this.statusListeners]) {
      listener(snapshot.status, snapshot.reason?.code, snapshot.reason?.detail);
    }
  }
}

export type { DocumentCollaborationSession } from './document-session-contract.ts';

/** Owned full-document collaboration replica. @public */
export type DocumentCollaborationHandle = CollaborationHandle<DocumentCollaborationSession>;

export type { CreateDocumentCollaborationOptions } from './document-session-options.ts';
export { readCollaborationDocument } from './document-read.ts';

/**
 * Create or join one full-document collaboration replica.
 *
 * The caller owns `ydoc`, `awareness`, and the provider, and destroys them after
 * `handle.destroy()`.
 *
 * @throws CollaborationSchemaError when the replica cannot start:
 * `invalid-document-id`, `invalid-session-id`, `invalid-identity`, or
 * `invalid-identity-color` for a bad option; `initialization-timeout` or
 * `initialization-aborted` when no room arrived; `already-initialized` for `create` on a
 * seeded room; `document-id-mismatch` for a room of another document;
 * `protocol-version-mismatch` or `schema-version-mismatch` for a room of another format;
 * `baseline-too-large`, `invalid-baseline`, or `no-main-document-part` for seed bytes that
 * cannot open; `concurrent-seed` or `blob-digest-mismatch` for a damaged room; a resource
 * limit code such as `too-many-nodes` or `blob-store-full`; or `missing-blob`,
 * `missing-root`, or `invalid-relationships` for shared state that does not form a document.
 *
 * @example
 * ```ts
 * await new Promise((resolve) => provider.once('sync', resolve));
 * const room = await createDocumentCollaboration({
 *   ydoc,
 *   awareness,
 *   documentId: 'room-1',
 *   identity: { actorId: 'user-1', name: 'Ada' },
 *   bootstrap: { kind: 'join' },
 * });
 * // Mount the editor with room.document and collaborationModule({ session: room.session }).
 * ```
 * @public
 */
export async function createDocumentCollaboration(
  options: CreateDocumentCollaborationOptions
): Promise<DocumentCollaborationHandle> {
  return createDocumentReplica(options, createSession, bytesOnRead);
}

export function createSession(parts: DocumentSessionParts): DocumentSession {
  return new DocumentSession(
    parts.ydoc,
    parts.awareness,
    parts.documentId,
    parts.sessionId,
    parts.identity,
    parts.registry,
    parts.materializer,
    parts.identityMap,
    parts.blobs,
    parts.attachWatchdogMs,
    parts.offlineEditing,
    parts.joined
  );
}
