import type { EditorDropEvent } from '../contracts/editor-drop.ts';
import type {
  DocumentChange,
  EditorError,
  EditorEvents,
  EditorHostChange,
  EditorRefusalEvent,
  EditorSnapshot,
  ParagraphsChangeEvent,
  ReviewDecisionEvent,
  ReviewChangesResolvedEvent,
  ReviewItemRevealEvent,
  Unsubscribe,
} from '../contracts/editor.ts';
import type { HistoryDiagnostic } from '../contracts/editor-scope.ts';
import type { EditorDiagnostic } from '../contracts/diagnostics.ts';
import type { ResolvedRevisionMarkup } from '../contracts/revision-markup.ts';
import type { Editor } from '../contracts/editor.ts';

// Adapter state subscriptions read the next snapshot. They do not handle errors.
const STATE_OBSERVER = Symbol.for('docx-editor.dev/state-observer');

/**
 * Public reads that can land buffered typing outside the snapshot derive: each reads layout,
 * the caret's page, or the ordered selection. The reads that derive from `snapshot()` hold
 * through the derive itself. `editor-read-purity.test.ts` checks every public read.
 */
export const HELD_EDITOR_READS = [
  'can',
  'canExecuteImageCommand',
  'isActive',
  'getCurrentPage',
  'getNoteDisplayMark',
  'getPageGeometry',
  'getSelectedTable',
  'getSelectionRange',
] as const satisfies ReadonlyArray<keyof Editor>;

/**
 * Reads in progress in this realm, across editors. A read in one editor can commit to a store
 * that another editor shares, and that editor then holds its notifications too.
 */
let activeReads = 0;

/** Per-instance notifications. Snapshot derivation stays lazy without subscribers. */
export function createEditorEvents(
  snapshot: () => EditorSnapshot,
  hostDocument: () => Document | null = () => null
) {
  /** The host document `hostChange` last reported; `undefined` before the first report. */
  let reportedHost: Document | null | undefined = undefined;
  const handlers: { [E in keyof EditorEvents]: Set<EditorEvents[E]> } = {
    hyperlinkNavigate: new Set(),
    dragOver: new Set(),
    drop: new Set(),
    change: new Set(),
    paragraphsChange: new Set(),
    selectionChange: new Set(),
    error: new Set(),
    historyDiagnostic: new Set(),
    diagnostic: new Set(),
    revisionMarkupChange: new Set(),
    reviewItemReveal: new Set(),
    reviewChangesResolved: new Set(),
    reviewDecision: new Set(),
    hostChange: new Set(),
    refusal: new Set(),
  };
  /**
   * Report a new host document. Every attach, move, heal and detach also re-publishes the
   * selection, so the check rides on that emission instead of each of those paths.
   */
  const syncHost = (): void => {
    const current = hostDocument();
    if (current === reportedHost) return;
    // Nothing to report before the first mount: a detached editor that never mounted.
    if (reportedHost === undefined && current === null) return;
    reportedHost = current;
    const value: EditorHostChange = Object.freeze({ document: current });
    for (const handler of [...handlers.hostChange]) handler(value);
  };
  /**
   * Internal listeners told of every document change and selection report. Unlike a
   * `selectionChange` listener, one does not make the report derive the snapshot, which would
   * land buffered typing on each tick.
   */
  const stateTicks = new Set<() => void>();
  const tick = (): void => {
    for (const handler of [...stateTicks]) handler();
  };
  let deferring = 0;
  let queuingRemoteNotifications = false;
  let draining = false;
  /** Depth of listeners that run directly from `dispatch`; see there. */
  let notifying = 0;
  let pending: Array<() => void> = [];
  /** Notifications that `afterRead` held, delivered before any later event. */
  let held: Array<() => void> = [];
  /** Whether a microtask drain is armed for `held`. */
  let readDrainScheduled = false;
  const dispatch = (notify: () => void): void => {
    if (deferring > 0 || draining) {
      // Keep the error with the notification that produced it. A remote update can queue
      // selection or host notifications as well as document changes, and a read or a local
      // edit can drain them later. A receiver listener must never fail the provider's apply.
      pending.push(queuingRemoteNotifications ? () => runRemoteNotification(notify) : notify);
    } else if (activeReads > 0) {
      // Another editor's read is in progress: hold this one too.
      pending.push(notify);
      holdPending();
    } else if (readDrainScheduled) {
      // A read's notifications still wait: deliver them first, so this event keeps its
      // synchronous delivery and never overtakes them.
      pending.push(notify);
      const firstError = drainPending();
      if (firstError) throw firstError.value;
    } else {
      // A listener runs outside any render here, so a read inside it holds nothing: the
      // commit it lands reaches `change` listeners before this event's handlers, in order.
      notifying += 1;
      try {
        notify();
      } finally {
        notifying -= 1;
      }
    }
  };
  /**
   * Run every queued notification, in order: first the held ones of a read, then the rest.
   * Returns the first error of the rest. A listener error of a held notification belongs to
   * no caller in this stack, so it reports as uncaught instead.
   */
  const drainPending = (): { readonly value: unknown } | undefined => {
    readDrainScheduled = false;
    draining = true;
    let heldError: { readonly value: unknown } | undefined;
    let firstError: { readonly value: unknown } | undefined;
    try {
      const reads = held;
      held = [];
      for (const notify of reads) {
        try {
          notify();
        } catch (error) {
          heldError ??= { value: error };
        }
      }
      // Listener edits follow every notification already queued by the commit.
      while (pending.length > 0) {
        const notifications = pending;
        pending = [];
        for (const notify of notifications) {
          try {
            notify();
          } catch (error) {
            firstError ??= { value: error };
          }
        }
      }
    } finally {
      draining = false;
    }
    if (heldError) {
      const { value } = heldError;
      queueMicrotask(() => {
        throw value;
      });
    }
    return firstError;
  };
  /**
   * Run work that can commit outside a commit scope, and hold the notifications of that
   * commit until the next event or a microtask, whichever comes first. A read lands buffered
   * typing: `snapshot()`, `isActive()`, and other reads flush it. React calls those reads while
   * a component renders, and a listener that ran inside one would update another component
   * during the render. State versions still move inside the work, so a read returns the state
   * after the commit.
   */
  const afterRead = <T>(read: () => T): T => {
    // An enclosing commit, drain, or listener delivers what the read queues.
    if (deferring > 0 || draining || notifying > 0) return read();
    deferring += 1;
    activeReads += 1;
    try {
      return read();
    } finally {
      activeReads -= 1;
      deferring -= 1;
      holdPending();
    }
  };
  /** Move queued notifications behind the held ones, and arm their microtask delivery. */
  function holdPending(): void {
    if (pending.length > 0) {
      held.push(...pending);
      pending = [];
    }
    if (held.length === 0 || readDrainScheduled) return;
    readDrainScheduled = true;
    queueMicrotask(() => {
      // A commit since the read already delivered these notifications.
      if (!readDrainScheduled || deferring > 0 || draining) return;
      const firstError = drainPending();
      // Nothing awaits this delivery, so a listener error reports as uncaught.
      if (firstError) throw firstError.value;
    });
  }
  return {
    /** Listen to every state tick without deriving the snapshot. Returns the unsubscribe. */
    onStateTick(handler: () => void): () => void {
      stateTicks.add(handler);
      return () => stateTicks.delete(handler);
    },
    requestHyperlinkNavigation(href: string, docLocation?: string): boolean {
      if (!handlers.hyperlinkNavigate.size) return false;
      let prevented = false;
      const request = {
        href,
        ...(docLocation !== undefined ? { docLocation } : {}),
        get defaultPrevented() {
          return prevented;
        },
        preventDefault() {
          prevented = true;
        },
      };
      for (const handler of [...handlers.hyperlinkNavigate]) handler(request);
      return prevented;
    },
    emitDragEvent(kind: 'dragOver' | 'drop', event: EditorDropEvent) {
      // Acceptance must finish before the browser returns from the native event.
      for (const handler of [...handlers[kind]]) handler(event);
    },
    /**
     * Keep host listeners outside a synchronous commit. Preview commits suppress listener
     * errors; ordinary commits propagate the first error after every queued event runs.
     * Remote notifications report their errors as uncaught, even if a later scope drains them.
     */
    defer<T>(run: () => T, listenerErrors: boolean | 'remote' = false): T {
      const propagate = listenerErrors === true && deferring === 0 && !draining;
      const previousRemote = queuingRemoteNotifications;
      queuingRemoteNotifications = listenerErrors === 'remote';
      let runFailed = false;
      deferring += 1;
      try {
        return run();
      } catch (error) {
        runFailed = true;
        throw error;
      } finally {
        queuingRemoteNotifications = previousRemote;
        deferring -= 1;
        if (deferring === 0 && !draining) {
          // A commit inside another editor's read: its listeners wait for that read too.
          if (activeReads > 0) {
            holdPending();
          } else {
            const firstError = drainPending();
            if (propagate && firstError && !runFailed) throw firstError.value;
          }
        }
      }
    },
    afterRead,
    /**
     * Deliver the held notifications of a read now. For bookkeeping that reads a value its
     * own listener keeps, such as a revision count, before the read's microtask runs.
     */
    deliverHeld(): void {
      // Inside a read, of this editor or another, delivery waits for that read.
      if (!readDrainScheduled || deferring > 0 || draining || activeReads > 0) return;
      const firstError = drainPending();
      if (firstError) {
        const { value } = firstError;
        queueMicrotask(() => {
          throw value;
        });
      }
    },
    /** Route the named methods of `members` through `afterRead`, in place. */
    holdReads<M extends object>(members: M, names: ReadonlyArray<keyof M & string>): M {
      const table = members as Record<string, unknown>;
      for (const name of names) {
        const read = table[name];
        if (typeof read !== 'function') throw new TypeError(`${name} is not a read`);
        table[name] = (...args: unknown[]) => afterRead(() => read.apply(members, args));
      }
      return members;
    },
    emitError(error: EditorError, isCurrent?: () => boolean) {
      dispatch(() => {
        for (const handler of [...handlers.error]) {
          // A listener can load another document or destroy the editor before the next listener.
          if (isCurrent && !isCurrent()) return;
          handler(error);
        }
      });
    },
    emitDocumentChange(change: DocumentChange) {
      dispatch(() => {
        tick();
        for (const handler of [...handlers.change]) handler(change);
      });
    },
    emitParagraphsChange(event: ParagraphsChangeEvent, isCurrent?: () => boolean) {
      dispatch(() => {
        for (const handler of [...handlers.paragraphsChange]) {
          if (isCurrent && !isCurrent()) return;
          handler(event);
        }
      });
    },
    emitSelectionChange() {
      dispatch(() => {
        // `hostChange` rides on this: every mount, move, heal and detach reports the selection,
        // so do not drop a "redundant" selection report from those paths.
        syncHost();
        tick();
        if (!handlers.selectionChange.size) return;
        const value = snapshot();
        for (const handler of [...handlers.selectionChange]) handler(value);
      });
    },
    emitHistoryDiagnostic(diagnostic: HistoryDiagnostic) {
      dispatch(() => {
        for (const handler of [...handlers.historyDiagnostic]) handler(diagnostic);
      });
    },
    emitDiagnostic(event: EditorDiagnostic) {
      dispatch(() => {
        for (const handler of [...handlers.diagnostic]) handler(event);
      });
    },
    emitRevisionMarkupChange(value: ResolvedRevisionMarkup) {
      dispatch(() => {
        for (const handler of [...handlers.revisionMarkupChange]) handler(value);
      });
    },
    emitReviewChangesResolved(event: ReviewChangesResolvedEvent) {
      dispatch(() => {
        const value = Object.freeze({ ...event, skipped: Object.freeze([...event.skipped]) });
        for (const handler of [...handlers.reviewChangesResolved]) handler(value);
      });
    },
    /** The surface asks `listening` first: finding out what a commit decided costs reads. */
    reviewDecisions: {
      listening: () => handlers.reviewDecision.size > 0,
      emit(event: ReviewDecisionEvent) {
        dispatch(() => {
          const changes = event.changes.map((change) => Object.freeze({ ...change }));
          const value = Object.freeze({ ...event, changes: Object.freeze(changes) });
          for (const handler of [...handlers.reviewDecision]) handler(value);
        });
      },
    },
    emitRefusal(event: EditorRefusalEvent) {
      dispatch(() => {
        const value = Object.freeze({ ...event });
        for (const handler of [...handlers.refusal]) handler(value);
      });
    },
    emitReviewItemReveal(event: ReviewItemRevealEvent) {
      dispatch(() => {
        const value = Object.freeze({ ...event });
        for (const handler of [...handlers.reviewItemReveal]) handler(value);
      });
    },
    hasErrorHandlers: () => {
      for (const listener of handlers.error) {
        if (!(STATE_OBSERVER in listener)) return true;
      }
      return false;
    },
    hasParagraphsChangeHandlers: () => handlers.paragraphsChange.size > 0,
    hasDiagnosticHandlers: () => handlers.diagnostic.size > 0,
    hasReviewChangesResolvedHandlers: () => handlers.reviewChangesResolved.size > 0,
    clear() {
      pending = [];
      held = [];
      readDrainScheduled = false;
      for (const set of Object.values(handlers)) set.clear();
    },
    on<E extends keyof EditorEvents>(event: E, handler: EditorEvents[E]): Unsubscribe {
      handlers[event].add(handler);
      return () => {
        handlers[event].delete(handler);
      };
    },
  };
}

function runRemoteNotification(notify: () => void): void {
  try {
    notify();
  } catch (error) {
    queueMicrotask(() => {
      throw error;
    });
  }
}
