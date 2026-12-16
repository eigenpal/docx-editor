// The background half of a large open: the surface is mounted and takes input, and its
// remaining pages lay out in short tasks (`surface-progressive-open.ts`).
//
// The open itself ended at the mount, so nothing here holds the document's bytes: a detach,
// an attach to another container, or an edit keeps the live surface. The tasks belong to the
// surface they started for, and stop once the facade holds another one; a destroyed surface
// cleans up its own opening state.

import {
  continueProgressiveOpen,
  progressiveOpenPending,
  progressiveOpenWait,
} from './surface-progressive-open.ts';
import { queueTask } from './sliced-steps.ts';

/** Leave time in the same frame to paint a keypress or open a toolbar menu. */
const OPENING_SLICE_MS = 4;

export interface OpeningLayoutHooks {
  /** The surface the facade holds now; the tasks stop once it is another one. */
  current(): object | null;
  /** The window the pages paint in: its tasks are the ones that run while it is visible. */
  view(): Window;
  /** Run one slice; the facade reports a throw as a failed open. */
  slice(run: () => boolean): boolean;
  /** The last page is laid out. */
  settled(): void;
}

function queueOpeningTask(run: () => void, view: Window): void {
  // Message tasks can run ahead of both input and the frame that shows it.
  // Only the remaining pages are background work. The mount keeps its priority.
  if (typeof view.scheduler?.postTask !== 'function') return queueTask(run, view);
  let started = false;
  const failed = (error: unknown) => {
    // A previous host window may close before dispatch. Retry only when the
    // task never started. A layout error must still reach the host exactly once.
    if (!started) return queueTask(run, view);
    queueTask(() => {
      throw error;
    }, view);
  };
  try {
    void view.scheduler
      .postTask(
        () => {
          started = true;
          run();
        },
        { priority: 'background' }
      )
      .catch(failed);
  } catch (error) {
    failed(error);
  }
}

// A removed iframe can discard a queued task without rejecting its promise.
// Only the latest task may advance this surface, even if the old host stays open.
const queued = new WeakMap<object, { view: Window; run: () => void }>();

function schedule(surface: object, run: () => void, view: Window): void {
  const task = { view, run };
  queued.set(surface, task);
  queueOpeningTask(() => {
    if (queued.get(surface) !== task) return;
    queued.delete(surface);
    run();
  }, view);
}

/** Move outstanding work with the pages. A font wait picks up the host when it ends. */
export function moveOpeningLayout(surface: object, view: Window): void {
  const task = queued.get(surface);
  if (task && task.view !== view) schedule(surface, task.run, view);
}

/** Lay out `surface`'s remaining pages in background tasks, if it has any. */
export function continueOpeningLayout(surface: object, hooks: OpeningLayoutHooks): void {
  if (!progressiveOpenPending(surface)) return;
  const slice = (): void => {
    if (hooks.current() !== surface) return;
    // Input can arrive while a task is queued. Check when the task runs so a
    // click or key can paint before another layout step. Synchronous reads
    // and reveals that need more pages can still finish the work directly.
    const wait = progressiveOpenWait(surface);
    if (wait) {
      void wait.then(() => schedule(surface, slice, hooks.view()));
      return;
    }
    // Select All and document-end navigation can finish layout between tasks.
    // A refresh still needs its completion signal to release the write guard.
    if (
      !progressiveOpenPending(surface) ||
      hooks.slice(() => continueProgressiveOpen(surface, OPENING_SLICE_MS))
    ) {
      hooks.settled();
      return;
    }
    schedule(surface, slice, hooks.view());
  };
  schedule(surface, slice, hooks.view());
}

/** An external refresh still opening when the mount ended: the host hears how the open ended. */
export interface OpeningRefresh {
  /** The refreshed bytes, once; null when this open is not a refresh. */
  take(): Uint8Array | null;
  /** Report a failed open. */
  crashed(error: unknown): void;
  /** Tell the refresh host the open ended, with its error when it failed. */
  mounted(bytes: Uint8Array, error?: unknown): void;
}

/**
 * `hooks`, with a refresh's ending reported to its host: on the last page once the open
 * settles, or with the error a slice threw. A failed refresh is not reported as settled, and
 * an open that is not a refresh throws as before.
 */
export function withOpeningRefresh(
  hooks: OpeningLayoutHooks,
  refresh: OpeningRefresh
): OpeningLayoutHooks {
  let failed = false;
  return {
    ...hooks,
    slice: (run) => {
      try {
        return hooks.slice(run);
      } catch (error) {
        const bytes = refresh.take();
        if (!bytes) throw error;
        refresh.crashed(error);
        refresh.mounted(bytes, error);
        failed = true;
        return true;
      }
    },
    settled: () => {
      if (failed) return;
      const bytes = refresh.take();
      hooks.settled();
      if (bytes) refresh.mounted(bytes);
    },
  };
}
