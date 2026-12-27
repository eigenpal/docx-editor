import type { TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import type { SemanticSelection } from '@docx-editor.dev/core/layout';
import type { ArmedFormat } from './caret-format-state.ts';

export interface SurfaceCommitOptions {
  /** Consecutive single-character deletions of w:t (CT_Text, ECMA-376 Part 1 §17.3.3.31). */
  readonly deleteDirection?: 'backward' | 'forward';
  /**
   * The edit keeps the selected cells, as a format does: they stay selected after Bold. Any other
   * edit ends the cell selection. Its cells changed, and its collapsed DOM selection still points
   * at the anchor from before the edit, so a kept rectangle would paint and report moved text.
   */
  readonly keepCellSelection?: boolean;
  /**
   * A refused run keeps the selected cells (w:tc, CT_Tc, ECMA-376 Part 1 §17.4.65): it changed
   * none of them. A run that lands still ends the cell selection.
   */
  readonly refusalKeepsCells?: boolean;
  readonly automation?: boolean;
  /**
   * Re-anchor this armed typing format at the POST-edit caret instead of retiring
   * it. The rule: Backspace, Delete and Enter keep the typing format — bold
   * pressed at a caret survives deleting a character or opening a new paragraph,
   * and applies to whatever is typed next there.
   */
  readonly rearmPending?: ArmedFormat;
  /** Queued composed text: it precedes the type buffer, and may leave its publish. */
  readonly composed?: { readonly publish: boolean };
  /**
   * The post-edit caret selects the drawing at it, as a host selection write does:
   * a proposed picture or object copy stays selected, also after undo and redo.
   */
  readonly selectsDrawing?: boolean;
  /**
   * The run sets `lastRejection` itself and the commit leaves it as the run left it, so a
   * refusal of the run is published once, with the reason the run gave.
   */
  readonly runOwnsRejection?: boolean;
}

/**
 * Observe the store's split result without enumerating every paragraph in the story.
 *
 * `currentTail` re-reads the tail after the commit: a collaboration session can give the new
 * paragraph another id within the same commit, and that rename publishes no split record.
 */
export function withSplitSelection(
  session: Pick<TreeDocxSessionView, 'subscribe'>,
  paragraphId: string,
  run: (selectionAfter: () => SemanticSelection | null) => void,
  currentTail: (tail: string, head: string) => string | null = (tail) => tail
): void {
  let tail: string | undefined;
  const unsubscribe = session.subscribe((change) => {
    for (const effect of change.splitJoin)
      if ('split' in effect && effect.split.from === paragraphId) tail = effect.split.tail;
  });
  try {
    run(() => {
      const current = tail && currentTail(tail, paragraphId);
      if (!current) return null;
      const position = { paragraphId: current, offset: 0 };
      return { anchor: position, head: position };
    });
  } finally {
    unsubscribe();
  }
}

/** An error a callback threw, boxed: a callback can throw `undefined`. */
export interface ThrownError {
  readonly value: unknown;
}

/**
 * Runs `run` and returns what it threw. A commit uses it for host callbacks: the commit
 * finishes its own work first, then throws the first host error.
 */
export function errorOf(run: () => void): ThrownError | undefined {
  try {
    run();
    return undefined;
  } catch (value) {
    return { value };
  }
}

/**
 * Throw `first`, or else `second`. When both hold an error, `first` reaches the caller and
 * `second` reports as uncaught in a microtask.
 */
export function throwFirst(first: ThrownError | undefined, second: ThrownError | undefined): void {
  if (first) {
    if (second) {
      const { value } = second;
      queueMicrotask(() => {
        throw value;
      });
    }
    throw first.value;
  }
  if (second) throw second.value;
}

/**
 * Run `run`, then throw the error that `held` returns, or else the one `run` threw. A held
 * error came first: buffered keys landed it ahead of this call's own edit.
 */
export function finishThenThrowHeld<T>(run: () => T, held: () => ThrownError | undefined): T {
  let result: T | undefined;
  const error = errorOf(() => {
    result = run();
  });
  throwFirst(held(), error);
  return result as T;
}

interface ActiveCommit {
  depth: number;
  settled?: Promise<void>;
  resolve?: () => void;
}
const commits = new WeakMap<HTMLElement, ActiveCommit>();

/** Reentrant saves wait until the active edit installs its final selection. */
export function pendingSurfaceCommit(container: HTMLElement): Promise<void> | undefined {
  const active = commits.get(container);
  if (!active) return undefined;
  active.settled ??= new Promise((resolve) => {
    active.resolve = resolve;
  });
  return active.settled;
}

/** Balance in finally, including nested edits and exceptions from host callbacks. */
export function beginSurfaceCommit(container: HTMLElement): () => void {
  const active = commits.get(container) ?? { depth: 0 };
  active.depth++;
  commits.set(container, active);
  return () => {
    if (--active.depth !== 0) return;
    commits.delete(container);
    active.resolve?.();
  };
}
