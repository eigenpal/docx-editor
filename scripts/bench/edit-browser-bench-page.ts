import type { Page } from '@playwright/test';
import type { EnginePerf } from '../../e2e/edit-browser-bench-harness.js';

/**
 * A page for the browser benchmark's probe that runs in this process. Its timers and frames go
 * to a virtual clock, and a wait runs the tasks that are due, one at a time. So the order of
 * the tasks is fixed, and a wait that nothing can satisfy fails when the tasks run out.
 */
export const PENDING = 'data-docx-layout-pending';
const FRAME_MS = 16;
/** A page that keeps queueing tasks fails here instead of running until the test times out. */
const MAX_TASKS = 5_000;

export interface BenchPage {
  readonly page: Page;
  /** The element that stands for the editor's container. */
  readonly host: HTMLElement;
  /** Set a property until the page closes, then put its original descriptor back. */
  replace(target: object, key: PropertyKey, value: unknown): void;
  onClose(run: () => void): void;
  /** Install the editor hook that the probe and `runEdit` call. */
  install(benchmarkPerf: () => EnginePerf | null, undo?: () => void): void;
  /** Send a trusted text input, as the browser does. */
  input(text: string): void;
  /** Run `commit` with every frame it requests delivered `delayMs` later. */
  withLateFrames(delayMs: number, commit: () => void): void;
  /** Virtual time now, in milliseconds. */
  time(): number;
}

/**
 * happy-dom reports the old value of an empty attribute as null, and a browser reports ''. The
 * engine only adds and removes this attribute, so its records alternate back from its state now.
 */
function withEmptyOldValues(records: MutationRecord[]): MutationRecord[] {
  const added = new Map<Node, boolean>();
  for (const record of [...records].reverse()) {
    if (record.attributeName !== PENDING) continue;
    const wasAdded = added.get(record.target) ?? (record.target as Element).hasAttribute(PENDING);
    (record as { oldValue: string | null }).oldValue = wasAdded ? null : '';
    added.set(record.target, !wasAdded);
  }
  return records;
}

/** Open a page, run `body`, and undo everything the page changed, however `body` ends. */
export async function withBenchPage<T>(
  insertText: (bench: BenchPage, text: string) => void,
  body: (bench: BenchPage) => Promise<T>
): Promise<T> {
  const closing: Array<() => void> = [];
  const tasks = new Map<number, { due: number; run: () => void }>();
  const { setImmediate } = globalThis;
  let time = 0;
  let nextId = 1;
  let lateFrames = 0;

  const queue = (run: () => void, delayMs: number): number => {
    tasks.set(nextId, { due: time + delayMs, run });
    return nextId++;
  };
  const cancel = (id: number): void => void tasks.delete(id);
  /** Run the earliest task, and the microtasks it queued. False when no task is left. */
  const runNext = async (): Promise<boolean> => {
    let next: [number, { due: number; run: () => void }] | undefined;
    for (const entry of tasks) if (!next || entry[1].due < next[1].due) next = entry;
    if (!next) return false;
    tasks.delete(next[0]);
    time = Math.max(time, next[1].due);
    next[1].run();
    await new Promise<void>((resolve) => setImmediate(resolve));
    return true;
  };

  const runUntil = async (done: () => unknown, failure: string): Promise<void> => {
    for (let count = 0; !done(); count += 1)
      if (count === MAX_TASKS || !(await runNext())) throw new Error(failure);
  };

  const host = document.createElement('div');
  const bench: BenchPage = {
    host,
    page: {
      evaluate: async (run: (arg: unknown) => unknown, arg: unknown) => {
        const result = run(arg);
        if (!(result instanceof Promise)) return result;
        // A promise from the page settles in a later task, so run the page until it does.
        let settled = false;
        const settle = () => void (settled = true);
        result.then(settle, settle);
        await runUntil(() => settled, 'the page promise never settled');
        return result;
      },
      waitForFunction: (ready: (arg: unknown) => unknown, arg: unknown) =>
        runUntil(() => ready(arg), 'the page condition never held'),
      keyboard: { insertText: async (text: string) => insertText(bench, text) },
    } as unknown as Page,
    replace(target, key, value) {
      const original = Object.getOwnPropertyDescriptor(target, key);
      closing.push(() => {
        if (original) Object.defineProperty(target, key, original);
        else Reflect.deleteProperty(target, key);
      });
      Object.defineProperty(target, key, { configurable: true, writable: true, value });
    },
    onClose: (run) => void closing.push(run),
    install(benchmarkPerf, undo) {
      bench.replace(window, '__DOCX_EDITOR_E2E__', {
        prepareEditBenchmark: () => ({}),
        benchmarkPerf,
        undoBenchmarkEdit: () => {
          undo?.();
          return true;
        },
      });
    },
    input(text) {
      const event = new InputEvent('beforeinput', {
        bubbles: true,
        data: text,
        inputType: 'insertText',
      });
      // The constructor always makes an untrusted event.
      Object.defineProperty(event, 'isTrusted', { value: true });
      host.dispatchEvent(event);
    },
    withLateFrames(delayMs, commit) {
      lateFrames = delayMs;
      try {
        commit();
      } finally {
        lateFrames = 0;
      }
    },
    time: () => time,
  };

  const errors: unknown[] = [];
  let result: { value: T } | undefined;
  try {
    // A one-page viewport, so the engine builds only the pages near the screen.
    const scroller = document.createElement('div');
    scroller.className = 'docx-editor__scroll-container';
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 900 });
    scroller.append(host);
    bench.onClose(() => scroller.remove());
    document.body.append(scroller);

    bench.replace(window, '__EDIT_BROWSER_BENCH__', undefined);
    bench.replace(window, 'setTimeout', (run: () => void, ms = 0) => queue(run, ms));
    bench.replace(window, 'clearTimeout', cancel);
    bench.replace(window, 'requestAnimationFrame', (run: FrameRequestCallback) =>
      queue(() => run(time), FRAME_MS + lateFrames)
    );
    bench.replace(window, 'cancelAnimationFrame', cancel);
    // The probe lives as long as its page, so it never removes what it attaches.
    const { MutationObserver } = globalThis;
    bench.replace(
      globalThis,
      'MutationObserver',
      class extends MutationObserver {
        constructor(callback: MutationCallback) {
          super((records, observer) => callback(withEmptyOldValues(records), observer));
          bench.onClose(() => this.disconnect());
        }
      }
    );
    const listen = document.addEventListener;
    bench.replace(document, 'addEventListener', (...args: Parameters<typeof listen>) => {
      bench.onClose(() => document.removeEventListener(...args));
      listen.apply(document, args);
    });
    result = { value: await body(bench) };
  } catch (error) {
    errors.push(error);
  }
  // Newest first, so a surface closes while its timers and observers still exist.
  for (const run of closing.reverse()) {
    try {
      run();
    } catch (error) {
      errors.push(error);
    }
  }
  tasks.clear();
  if (errors.length > 1) throw new AggregateError(errors, 'the page failed and did not close');
  if (!result || errors.length > 0) throw errors[0];
  return result.value;
}
