/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The context a `run` hands to its callback: one queue, one document, one sync at a time.
//
// `sync()` commits all queued writes in one transaction. Read-derived proxy dependencies
// can require read-only preflight batches. They share one revision with the final write
// batch, so a concurrent change refuses the sync instead of retargeting an edit.
// A read on a proxy that a write in the same sync returns follows the writes, on the
// revision they produce. A write on such a proxy still requires a separate sync.
//
// CONDITIONAL WRITES. A context that has read from the document remembers the revision it read
// at, and a later batch that writes is sent conditional on that revision. This is what stops a
// decision made from a cached read being applied to a document that has since moved — the case
// the whole read-decide-write shape of a batching API invites. A context that has not read
// anything has nothing to be stale about, so its writes go out unconditionally, which is what an
// unconditional command wants. Adopting an object counts as having read: its loaded state came
// from some revision, and the run that writes from it is the one that has to be conditional.
//
// EACH CONTEXT IS ITS OWN. Two runs on one runtime never share a queue, so their actions cannot
// interleave into one batch however their awaits happen to schedule. See `runtime.ts` for why
// that isolation — rather than serializing runs — is the answer for nesting.

import type {
  AutomationBatchRequest,
  AutomationHost,
  AutomationOperation,
} from '@docx-editor.dev/core/automation';
import type { Document } from '../model/document.ts';
import { batchFailure, planBatch, settleBatch } from './batch.ts';
import type { AnnotationStore } from './annotation-store.ts';
import type { ClientObject } from './client-object.ts';
import { DocxEditorError, fail, isDocxEditorError } from './errors.ts';
import type { DocumentCapabilities, RevisionTextView } from './runtime.ts';
import {
  AUTHOR_HOOK,
  QUEUE_HOOK,
  INTERNALS,
  REBIND,
  RELEASE,
  type ContextInternals,
  type RootHandles,
} from './internals.ts';
import { ActionQueue, type QueuedAction } from './queue.ts';
import { TrackedObjects } from './tracked-objects.ts';

/** What a context needs from the runtime that made it. */
export interface RuntimeSession {
  readonly host: AutomationHost;
  readonly capabilities: DocumentCapabilities;
  /** Who a comment this runtime writes is recorded as, or absent when it may not write one. */
  readonly author?: string;
  /** Revision view used by standard Office.js-compatible text reads and searches. */
  readonly revisionTextView: RevisionTextView;
  /**
   * Told about each refused batch before it is thrown, with the batch's operations. A listener
   * that throws is ignored.
   */
  readonly onRefusal?: (error: DocxEditorError, operations: readonly AutomationOperation[]) => void;
  /**
   * Told about each batch that threw an error other than a refusal, before it propagates: an
   * engine defect. A listener that throws is ignored.
   */
  readonly onException?: (error: unknown, operations: readonly AutomationOperation[]) => void;
  /** Identity for adoption checks. The session object itself. */
  readonly id: object;
  /** This runtime's proofing annotations. Absent in a preview, which refuses them. */
  readonly annotations?: AnnotationStore;
  roots(): RootHandles;
  /** Refuse if the runtime has been disposed. */
  assertLive(target?: string): void;
  /**
   * Build the document proxy for a context.
   *
   * Injected rather than imported, so this module does not depend on the object model that
   * depends on it. The runtime composes the two; the context only knows it can ask for one.
   */
  openDocument(context: RequestContext): Document;
}

/**
 * What a `run` hands its callback: one queue, one document, one sync at a time.
 *
 * `sync()` commits all queued commands in one atomic transaction. Supported read-derived
 * proxy dependencies can require additional read-only transport calls before that commit.
 * These reads and the final write share one revision; a concurrent change refuses the sync.
 * A read on an object that a write in the same sync returns (the range `insertText` wrote,
 * the paragraph `insertParagraph` created) is answered after that commit, on the revision it
 * produced. If that read fails, the writes stay applied and `sync()` rejects with the read's
 * error code, with `debugInfo.innerError.code` `edit.read-after-commit`: read again, and do not
 * apply the same edit again. A write on such an object requires a separate sync.
 *
 * Conditional writes come from the same place. A context that has READ from the document
 * remembers the revision it read at, and a later batch that writes goes out conditional on it,
 * failing `StaleDocument` if the document moved. That is what stops a decision made from a cached
 * read being applied to a document that has since changed — the hazard the read-decide-write
 * shape of any batching API invites. A context that has read nothing has nothing to be stale
 * about, so its writes go out unconditionally.
 *
 * @public
 */
export class RequestContext {
  readonly #session: RuntimeSession;
  readonly #queue = new ActionQueue();
  readonly #created = new Set<ClientObject>();
  readonly #tracked = new Set<ClientObject>();
  readonly #internals: ContextInternals;
  readonly #trackedObjects: TrackedObjects;
  #document: Document | undefined;
  #finished = false;
  /** The revision this context last saw. `null` until it has read from the document. */
  #readRevision: number | null = null;
  #syncInFlight = false;

  private constructor(session: RuntimeSession) {
    this.#session = session;
    this.#internals = {
      host: session.host,
      capabilities: session.capabilities,
      ...(session.author === undefined ? {} : { author: session.author }),
      revisionTextView: session.revisionTextView,
      ...(session.annotations === undefined ? {} : { annotations: session.annotations }),
      queue: this.#queue,
      session: session.id,
      roots: () => session.roots(),
      assertUsable: (target?: string) => {
        this.#session.assertLive(target);
        if (this.#finished) {
          fail({
            code: 'InvalidRequestContext',
            ...(target === undefined ? {} : { target }),
          });
        }
      },
      isFinished: () => this.#finished,
      readRevision: () => this.#readRevision,
      register: (object) => {
        this.#created.add(object as ClientObject);
      },
      track: (object) => {
        this.#tracked.add(object as ClientObject);
      },
      untrack: (object) => {
        this.#tracked.delete(object as ClientObject);
      },
      isTracked: (object) => this.#tracked.has(object as ClientObject),
      disown: (object) => {
        this.#created.delete(object as ClientObject);
        this.#tracked.delete(object as ClientObject);
      },
    };
    this.#trackedObjects = new TrackedObjects(this.#internals, (object) =>
      this.#created.has(object)
    );
    // Not a class member, so it stays out of the public declarations and of enumeration.
    Object.defineProperty(this, AUTHOR_HOOK, { get: () => session.author });
    Object.defineProperty(this, QUEUE_HOOK, {
      value: Object.freeze({
        // A supported tracking-mode assignment is a runtime setting, not a document edit: a
        // helper's own first sync may carry it, as it would carry the caller's next sync.
        writes: () =>
          this.#queue.pending.filter((action) => action.sort === 'write' && !action.runtimeSetting)
            .length,
      }),
    });
  }

  /**
   * The document this run is against.
   *
   * The SAME object for the life of the context, like every navigation property in this API: a
   * consumer who loads `context.document.body` and then reads its text is talking about one
   * object, and a fresh proxy per access would put the load on one and the read on another.
   */
  get document(): Document {
    this.#internals.assertUsable('document');
    this.#document ??= this.#session.openDocument(this);
    return this.#document;
  }

  /**
   * What the document host behind this context can do.
   *
   * @docxEditorExtension
   */
  get capabilities(): DocumentCapabilities {
    return this.#session.capabilities;
  }

  /** Objects kept addressable past the run that created them. See {@link TrackedObjects}. */
  get trackedObjects(): TrackedObjects {
    return this.#trackedObjects;
  }

  /**
   * Resolve read prerequisites, then commit queued writes atomically and hydrate answers.
   *
   * An empty queue is not a round trip. Office.js-shaped code syncs defensively at the end of a
   * batch, and turning "nothing to say" into a host call would make a no-op sync advance a
   * revision and fire a change event for nobody.
   */
  async sync(): Promise<void> {
    this.#internals.assertUsable();
    if (this.#syncInFlight) fail({ code: 'InvalidRequestContext' });
    const actions = this.#queue.take();
    if (actions.length === 0) return;

    this.#syncInFlight = true;
    try {
      let remaining = actions.filter((action) => !action.nullableLoad?.isNull);
      const hasWrites = actions.some((action) => action.sort === 'write');
      let pinnedRevision: number | undefined;
      // What a refusal reports as `expectedRevision`: the revision this context last read at,
      // and only for a batch that writes. Revisions pinned internally (dependency phases,
      // resource preparation) are not reported.
      const reportedRevision =
        hasWrites && this.#readRevision !== null ? this.#readRevision : undefined;
      const blocked = (action: QueuedAction): boolean =>
        action.dependencies?.some((path) => !path.isAddressable) ?? false;
      // A read on an object a write in this batch returns has no value before the write, so
      // it waits for the commit instead of refusing the batch. Writes on such an object are
      // not moved: they stay blocked and refuse before anything commits.
      const produced = new Set(
        actions.flatMap((action) => (action.sort === 'write' ? (action.produces ?? []) : []))
      );
      const readsCreated = (action: QueuedAction): boolean =>
        action.sort === 'read' &&
        (action.dependencies?.some((path) => !path.isAddressable && produced.has(path.origin)) ??
          false);
      const afterWrites = produced.size ? remaining.filter(readsCreated) : [];
      if (afterWrites.length) {
        const moved = new Set(afterWrites);
        remaining = remaining.filter((action) => !moved.has(action));
      }
      // Read prerequisites never publish edits. Every phase and the final transaction use
      // one revision so another writer cannot retarget an edit between dependency reads.
      while (remaining.some(blocked)) {
        pinnedRevision ??=
          hasWrites && this.#readRevision !== null
            ? this.#readRevision
            : this.#session.host.revision();
        const ready = remaining.filter((action) => action.sort === 'read' && !blocked(action));
        if (ready.length === 0)
          fail({ code: 'InvalidObjectPath', target: remaining.find(blocked)?.label });
        await this.#dispatch(ready, pinnedRevision, reportedRevision);
        await this.#continue(pinnedRevision, reportedRevision);
        const sent = new Set(ready);
        remaining = remaining.filter((action) => !sent.has(action) && !action.nullableLoad?.isNull);
      }
      // A listing whose items load properties, in a batch that writes. Every read in a batch
      // answers the document as it was before the batch's writes, so the listing and the item
      // reads it queues go first, on the same pinned revision as the writes.
      const early = hasWrites
        ? remaining.filter((action) =>
            typeof action.continues === 'function' ? action.continues() : action.continues === true
          )
        : [];
      if (early.length) {
        pinnedRevision ??=
          this.#readRevision !== null ? this.#readRevision : this.#session.host.revision();
        await this.#dispatch(early, pinnedRevision, reportedRevision);
        await this.#continue(pinnedRevision, reportedRevision);
        const sent = new Set(early);
        remaining = remaining.filter((action) => !sent.has(action) && !action.nullableLoad?.isNull);
      }
      if (remaining.length) {
        const expected =
          pinnedRevision ??
          (hasWrites && this.#readRevision !== null ? this.#readRevision : undefined);
        await this.#dispatch(remaining, expected, reportedRevision);
        // A batch with no writes: the item reads follow on the revision the listing answered.
        await this.#continue(this.#readRevision ?? undefined, reportedRevision);
      }
      // The reads on created objects, pinned to the revision the writes produced. A read the
      // writes did not make addressable refuses here, after the commit, and the writes stay.
      if (afterWrites.length) await this.#readAfterCommit(afterWrites, blocked);
    } finally {
      for (const action of actions) action.dispose?.();
      for (const action of this.#queue.takeContinuations()) action.dispose?.();
      this.#syncInFlight = false;
      // View state: annotation marks follow what this sync did, whether or not it succeeded.
      this.#session.annotations?.paintIfChanged();
    }
  }

  /**
   * Answer the reads on objects this sync's writes created, after those writes committed.
   *
   * Every refusal from here carries `edit.read-after-commit`: elsewhere `StaleDocument` and
   * `InvalidObjectPath` mean nothing was applied, and a caller that re-applies on them would
   * write the same edit twice.
   */
  async #readAfterCommit(
    reads: readonly QueuedAction[],
    blocked: (action: QueuedAction) => boolean
  ): Promise<void> {
    let pending = reads;
    try {
      while (pending.length) {
        const ready = pending.filter((action) => !blocked(action));
        if (ready.length === 0)
          fail({ code: 'InvalidObjectPath', target: pending.find(blocked)?.label });
        const revision = this.#readRevision ?? undefined;
        await this.#dispatch(ready, revision, undefined);
        await this.#continue(revision, undefined);
        const sent = new Set(ready);
        pending = pending.filter((action) => !sent.has(action) && !action.nullableLoad?.isNull);
      }
    } catch (error) {
      if (!isDocxEditorError(error)) throw error;
      throw new DocxEditorError({
        code: error.code,
        ...(error.target === undefined ? {} : { target: error.target }),
        ...(error.expectedRevision === undefined
          ? {}
          : { expectedRevision: error.expectedRevision }),
        ...(error.actualRevision === undefined ? {} : { actualRevision: error.actualRevision }),
        diagnostic: 'edit.read-after-commit',
      });
    }
  }

  /** Send the item reads that settling the previous batch queued, on the given revision. */
  async #continue(
    expectedRevision: number | undefined,
    reportedRevision: number | undefined
  ): Promise<void> {
    const reads = this.#queue.takeContinuations();
    if (reads.length === 0) return;
    try {
      await this.#dispatch(reads, expectedRevision, reportedRevision);
    } finally {
      for (const action of reads) action.dispose?.();
    }
  }

  async #dispatch(
    actions: readonly QueuedAction[],
    expectedRevision: number | undefined,
    reportedRevision: number | undefined
  ): Promise<void> {
    const planned = planBatch(actions);
    try {
      await this.#execute(actions, planned, expectedRevision, reportedRevision);
    } catch (error) {
      if (!isDocxEditorError(error)) {
        try {
          this.#session.onException?.(error, planned.operations);
        } catch {
          /* an observer must never change what the caller sees */
        }
      }
      throw error;
    }
  }

  async #execute(
    actions: readonly QueuedAction[],
    planned: ReturnType<typeof planBatch>,
    expectedRevision: number | undefined,
    reportedRevision: number | undefined
  ): Promise<void> {
    const request: AutomationBatchRequest = {
      operations: planned.operations,
      ...(expectedRevision === undefined ? {} : { expectedRevision }),
    };
    // Resource preparation is read-only. Pin even a write-only first batch before an
    // asynchronous font/image load gives another writer a chance to change the document.
    if (this.#session.host.prepare) {
      const pinned = {
        ...request,
        expectedRevision: request.expectedRevision ?? this.#session.host.revision(),
      };
      try {
        await this.#session.host.prepare(pinned);
      } catch (error) {
        throw isDocxEditorError(error) ? this.#refused(error, planned.operations) : error;
      }
      const response = this.#session.host.execute(pinned);
      if (!response.ok)
        throw this.#refused(batchFailure(response, actions, reportedRevision), planned.operations);
      settleBatch(actions, response);
      this.#readRevision = response.revision;
      return;
    }
    const response = this.#session.host.execute(request);
    if (!response.ok)
      throw this.#refused(batchFailure(response, actions, reportedRevision), planned.operations);
    settleBatch(actions, response);
    if (planned.hasRead || planned.hasWrite) this.#readRevision = response.revision;
  }

  #refused(error: DocxEditorError, operations: readonly AutomationOperation[]): DocxEditorError {
    try {
      this.#session.onRefusal?.(error, operations);
    } catch {
      /* an observer must never change what the caller sees */
    }
    return error;
  }

  /** @internal The seam proxies reach the context through. */
  get [INTERNALS](): ContextInternals {
    return this.#internals;
  }

  /** @internal Only `run` may build one, and only `run` may end one. */
  static begin(session: RuntimeSession): {
    context: RequestContext;
    adopt: (objects: readonly ClientObject[]) => void;
    finish: () => void;
  } {
    const context = new RequestContext(session);
    return {
      context,
      adopt(objects) {
        for (const object of objects) context.#adopt(object);
      },
      finish() {
        context.#finish();
      },
    };
  }

  /**
   * Take over an object a PREVIOUS run tracked.
   *
   * Three refusals, and adoption is explicit so that each of them can happen here rather than as
   * something strange later:
   *
   * ANOTHER RUNTIME. Its handles name a document this host never opened, so they would resolve
   * against the wrong document or not at all.
   *
   * A RUN STILL IN FLIGHT. The object is that run's, and rebinding it would send that run's next
   * call into this context's queue — two runs' work in one batch, which is precisely what a
   * context per run exists to prevent — while leaving two registries claiming its lifetime. So the
   * handover waits for the owner to finish, and nothing about the object moves in the meantime.
   *
   * NOT TRACKED. A released object has already had its lifetime applied, and reviving it would
   * make `trackedObjects` advisory.
   *
   * A successful handover is a MOVE: the source gives up its claims, this context takes them, and
   * the revision the source had read at comes along — the object's loaded state was read then, and
   * a write computed from it has to be conditional on that, not on whatever the document is at by
   * the time this run writes.
   */
  #adopt(object: ClientObject): void {
    const source = object.context;
    // Already ours: `run([kept, kept], ...)` asks for one handover, not a second from itself.
    if (source === this) return;

    const internals = source[INTERNALS];
    if (internals.session !== this.#session.id) {
      throw new DocxEditorError({ code: 'InvalidObjectPath' });
    }
    // Before the tracking check: an object whose run is still going has not been released,
    // whatever it is or is not tracked by, so `InvalidObjectPath` would be the wrong answer.
    if (!internals.isFinished()) {
      throw new DocxEditorError({ code: 'ObjectInUse' });
    }
    if (!internals.isTracked(object)) {
      throw new DocxEditorError({ code: 'InvalidObjectPath' });
    }

    const carried = internals.readRevision();
    internals.disown(object);
    object[REBIND](this);
    this.#created.add(object);
    this.#tracked.add(object);
    if (carried !== null) this.#carryRead(carried);
  }

  /**
   * Inherit a revision an adopted object's state was read at.
   *
   * The OLDEST of them when several objects are adopted: a batch is conditional on one revision,
   * and the newest would let a decision made from the oldest object's state be applied to a
   * document that had moved past it — the exact thing being prevented.
   */
  #carryRead(revision: number): void {
    this.#readRevision =
      this.#readRevision === null ? revision : Math.min(this.#readRevision, revision);
  }

  /**
   * End of the run.
   *
   * Queued actions are DROPPED, never flushed: a callback that returned without syncing did not
   * ask for its writes to happen, and a callback that threw certainly did not. Then every object
   * this context made is released except the ones tracking kept.
   */
  #finish(): void {
    if (this.#finished) return;
    this.#finished = true;
    this.#queue.clear();
    for (const object of this.#created) {
      if (this.#tracked.has(object)) continue;
      object[RELEASE]();
    }
    this.#created.clear();
  }
}
