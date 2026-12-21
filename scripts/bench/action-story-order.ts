// A consumer can copy a cached array without calling a session method.
// Keep the array identity so the position index stays warm. Use this only
// with generated, mutable fixture arrays. Always restore the original slots.
export function observeStoryOrder<T>(ids: readonly string[], visit: () => void, run: () => T): T {
  const slots = ids.map((_, i) => Object.getOwnPropertyDescriptor(ids, i)!);
  let installed = 0;
  try {
    for (const descriptor of slots) {
      Object.defineProperty(ids, installed, {
        configurable: true,
        enumerable: descriptor.enumerable,
        get() {
          visit();
          return descriptor.value;
        },
      });
      installed++;
    }
    return run();
  } finally {
    for (let i = 0; i < installed; i++) Object.defineProperty(ids, i, slots[i]!);
  }
}
