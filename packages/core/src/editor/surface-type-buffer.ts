/**
 * Batched typing for the paginated surface.
 *
 * A keystroke burst used to pay one commit + one synchronous layout PER CHARACTER, so a
 * backlog of N queued keys blocked the main thread for N × flush. The DOM input pathway now
 * appends plain `insertText` data here and lands the whole buffer through ONE `type()` call:
 * one transaction, one tracked `w:ins`, one undo step, one layout flush. The flush task is a
 * plain `setTimeout(0)`: queued input events outrank timers, so every key already waiting
 * appends before the timer fires, and an isolated keystroke still lands within the same
 * event-loop turn.
 *
 * The buffer holds TEXT ONLY, no position: `type()` resolves the model selection at flush
 * time, and every other way the selection or document can move flushes the buffer first
 * (`commit` head-flush plus the explicit flushes on selection, undo/redo, geometry reads,
 * composition, save and teardown), so the selection at flush time is the selection the first
 * buffered key saw. A peer's commit is the one change that cannot flush the buffer first, so
 * `flush` carries the selection across it before the text lands.
 *
 * The typed text becomes run text: ECMA-376 Part 1 §17.3.3.31 `t` (`CT_Text`) in
 * §17.3.2.25 `r` (`CT_R`).
 */
import type { HostTimers } from './host-realm.ts';

export interface TypeBufferDeps {
  readonly timers: Pick<HostTimers, 'setTimeout' | 'clearTimeout'>;
  /** Wraps the flush task, as every surface task is wrapped (the field results scope). */
  readonly task: (run: () => void) => () => void;
  /** One land at a time, shared with the composed lane. */
  readonly landing: { active(): boolean; wrap(task: () => void): () => void };
  /** Lands composed text, which was queued before the buffer. */
  readonly landComposed: () => void;
  /** A peer's commit waits for the layout pass that carries the selection across it. */
  readonly remoteCarryPending: () => boolean;
  /** A published read is running: it must not run a layout pass. */
  readonly inPublishedRead: () => boolean;
  /** Runs the pending layout pass. */
  readonly flushLayout: () => void;
  /** Commits `text` at the selection as one typing step. */
  readonly land: (text: string) => void;
  /** Called after `land` returned, and after a `land` that committed and then threw. */
  readonly landed: () => void;
  /**
   * The document revision. A `land` that throws after the revision moved committed the text:
   * the error came from code that ran after the commit, such as a host listener.
   */
  readonly revision: () => number;
}

export interface TypeBuffer {
  /** Appends typed text and arms the flush task. */
  enqueue(text: string): void;
  /** Lands composed text, then the buffer. A host move can land keys once the peer caret is mapped. */
  flush(reason?: 'selectionMove'): void;
  /** Whether a flush is running: the commit it makes is the typing run's own. */
  flushing(): boolean;
  /** Whether typed text waits to land. */
  pending(): boolean;
  /**
   * Takes the error that code after a landed commit threw, such as a host listener. A flush
   * holds that error instead of throwing it: the flush often runs first inside another edit
   * (Enter, a command), and that edit must still run. The edit's caller then throws it. An
   * error that nobody takes reports as uncaught in a microtask.
   */
  takeHostError(): { readonly value: unknown } | undefined;
}

export function createTypeBuffer(deps: TypeBufferDeps): TypeBuffer {
  let buffer = '';
  let timer: number | null = null;
  let flushing = false;
  /** The layout pass that carries the selection across a peer's commit is running. */
  let carrying = false;
  /** The first error that a landed commit's host code threw, until a caller takes it. */
  let hostError: { readonly value: unknown } | undefined;

  function holdHostError(value: unknown): void {
    if (hostError) {
      // Only the first error reaches a caller; a later one still reports.
      queueMicrotask(() => {
        throw value;
      });
      return;
    }
    const held = { value };
    hostError = held;
    queueMicrotask(() => {
      if (hostError !== held) return;
      hostError = undefined;
      throw value;
    });
  }

  /** Land the buffer in its own task, once the input events already queued have appended. */
  function arm(): void {
    if (timer !== null) return;
    timer = deps.timers.setTimeout(
      deps.task(() => {
        timer = null;
        flush();
      }),
      0
    );
  }

  function flush(reason?: 'selectionMove'): void {
    // Reentrancy first, timer second: a reentrant call (host code inside the flush's own
    // onChange enqueuing more text) must not clear the fresh timer that new text just armed,
    // or it would sit unflushed until an unrelated flush point.
    if (flushing || deps.landing.active()) return;
    if (carrying && (reason !== 'selectionMove' || deps.remoteCarryPending())) return;
    deps.landing.wrap(deps.landComposed)();
    // The buffer lands at the selection, and a peer's commit carries the selection only when
    // its layout pass publishes. Landing before that pass put the text at the offset the caret
    // had before the peer's text arrived, inside the peer's words, so a typing run that a
    // peer's commit split came out reordered (#2673). Run that pass first. A published read
    // must not run it, so the text stays buffered for its own task.
    if (buffer.length > 0 && deps.remoteCarryPending()) {
      if (deps.inPublishedRead()) return arm();
      // A host may move the caret from the layout notification after the mapping finishes.
      // A pass that throws keeps uncommitted keys for the next flush point.
      carrying = true;
      try {
        deps.flushLayout();
      } finally {
        carrying = false;
      }
    }
    if (timer !== null) {
      deps.timers.clearTimeout(timer);
      timer = null;
    }
    if (buffer.length > 0) {
      const text = buffer;
      buffer = '';
      const before = deps.revision();
      let returned = false;
      flushing = true;
      try {
        deps.land(text);
        returned = true;
      } catch (error) {
        // A land that fails before its commit must not eat the keystrokes: put them back
        // (ahead of anything enqueued meanwhile, preserving order) for the next flush point.
        if (deps.revision() === before) {
          buffer = text + buffer;
          throw error;
        }
        // A land that fails after its commit already holds them: putting them back typed
        // them twice (#2683). The edit that this flush runs ahead of still runs.
        holdHostError(error);
      } finally {
        flushing = false;
        // The typing run continues after a host listener that threw after the commit.
        if (returned || deps.revision() !== before) deps.landed();
      }
    }
  }

  return {
    enqueue(text) {
      buffer += text;
      arm();
    },
    flush,
    flushing: () => flushing,
    pending: () => buffer.length > 0,
    takeHostError() {
      const held = hostError;
      hostError = undefined;
      return held;
    },
  };
}
