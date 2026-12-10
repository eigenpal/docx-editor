// One layout flush for a burst of background events, such as image resources that settle or
// hyphenation patterns that load. The first event queues a flush in a zero-delay timer, and
// later events before it runs join it.

/**
 * A function that queues `flush` once: calls before the queued flush runs do nothing. `wrap`
 * binds the flush to the surface's field scope, and `setTimeout` is the surface's host timer.
 */
export function queuedFlush(
  setTimeout: (task: () => void, delay: number) => unknown,
  wrap: (task: () => void) => () => void,
  flush: () => void
): () => void {
  let queued = false;
  const run = wrap(() => {
    queued = false;
    flush();
  });
  return () => {
    if (queued) return;
    queued = true;
    setTimeout(run, 0);
  };
}
