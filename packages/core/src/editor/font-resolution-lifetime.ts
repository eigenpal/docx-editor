/** One font origin can be replaced without replacing its document session. */
export function createFontResolutionLifetime() {
  let generation = 0;
  // The first document usually advances the lifetime before any font request.
  // Aborting an unused controller creates an AbortError and can make V8 parse
  // the entire calling module again to record its stack.
  let controller: AbortController | undefined;
  const capture = () => {
    const active = (controller ??= new AbortController());
    return {
      generation,
      signal: active.signal,
      current: () => controller === active && !active.signal.aborted,
    };
  };
  return {
    get generation() {
      return generation;
    },
    capture,
    advance() {
      const previous = controller;
      controller = undefined;
      generation += 1;
      // Abort after the caller finishes its synchronous state transition. An
      // abort listener can synchronously load a document or replace fonts again.
      return { ...capture(), cancelPrevious: () => previous?.abort() };
    },
    dispose: () => (controller ??= new AbortController()).abort(),
  };
}
