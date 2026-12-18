import type { TreeDocxSessionView } from '../binding/tree-session-contract.ts';

// A save or a rich copy can start while a long format is still in progress.
// Capture the immutable package immediately after the last preceding press.
// Later presses must not change its contents, even if they arrive first.
interface Reader {
  run(): void;
  reject(error: unknown): void;
}
interface PendingFormat {
  enqueue(reader: Reader): void;
  flush(): void;
}
// A surface can change windows, and another editor can reuse its former
// container. Capture the document session, whose identity survives both.
const accepting = new WeakMap<TreeDocxSessionView, PendingFormat>();
export function hasPendingFormat(session: TreeDocxSessionView): boolean {
  return accepting.has(session);
}

export function flushCapturedFormat(session: TreeDocxSessionView) {
  accepting.get(session)?.flush();
}

export function captureAfterFormat<T>(
  session: TreeDocxSessionView,
  read: () => T
): Promise<T> | undefined {
  const pending = accepting.get(session);
  if (!pending) return;
  return new Promise((resolve, reject) => {
    pending.enqueue({
      run() {
        try {
          resolve(read());
        } catch (error) {
          reject(error);
        }
      },
      reject,
    });
  });
}

export function createFormatCaptures(session: TreeDocxSessionView, flush: () => void) {
  const waiting = new Map<object, Reader[]>();
  return {
    follow(step: object | undefined) {
      if (!step) {
        if (accepting.get(session)?.flush === flush) accepting.delete(session);
        return;
      }
      accepting.set(session, {
        flush,
        enqueue(reader) {
          let readers = waiting.get(step);
          if (!readers) waiting.set(step, (readers = []));
          readers.push(reader);
        },
      });
    },
    requested: (step: object) => waiting.has(step),
    capture(step: object) {
      const readers = waiting.get(step);
      if (!readers) return;
      waiting.delete(step);
      for (const reader of readers) reader.run();
    },
    cancel(error: unknown) {
      if (accepting.get(session)?.flush === flush) accepting.delete(session);
      for (const readers of waiting.values()) for (const reader of readers) reader.reject(error);
      waiting.clear();
    },
  };
}
