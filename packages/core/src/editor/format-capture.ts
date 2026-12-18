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
const accepting = new WeakMap<object, PendingFormat>();
export function flushCapturedFormat(container: object) {
  accepting.get(container)?.flush();
}

export function captureAfterFormat<T>(container: object, read: () => T): Promise<T> | undefined {
  const pending = accepting.get(container);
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

export function createFormatCaptures(container: object, flush: () => void) {
  const waiting = new Map<object, Reader[]>();
  return {
    follow(step: object | undefined) {
      if (!step) {
        accepting.delete(container);
        return;
      }
      accepting.set(container, {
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
      accepting.delete(container);
      for (const readers of waiting.values()) for (const reader of readers) reader.reject(error);
      waiting.clear();
    },
  };
}
