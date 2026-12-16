/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A batch over a PDF export pool: back-pressure on the sources, results in order or as they come.
import type { PdfBatchItem, PdfPoolBatchOptions, PdfPoolExportOptions } from './pool-options.ts';
import type { PdfExportResult } from './types.ts';

/** What a batch needs from its pool. */
export interface BatchHost {
  /** How many documents of one batch can be read ahead of its consumer. */
  readonly readAhead: number;
  /** True when the pool accepts a document now without a queue-full refusal. */
  hasCapacity(): boolean;
  /** Throws for options that every document of the batch would refuse. */
  check(options: PdfPoolExportOptions): void;
  /**
   * The error that ends the batch when no document can be converted any more: the pool closed
   * or failed, or `signal` aborted. Undefined while the batch can continue.
   */
  stopError(signal: AbortSignal | undefined): unknown;
  /** Submit a document that belongs to `batch`. */
  submit(
    source: Uint8Array,
    options: PdfPoolExportOptions,
    batch: object
  ): Promise<PdfExportResult>;
  /** Cancel the documents of `batch` that still wait in the queue. */
  cancelQueued(batch: object): void;
  /** Call `listener` after each document settles. Returns a function that removes it. */
  onSettled(listener: () => void): () => void;
}

type AnySource = Iterable<Uint8Array> | AsyncIterable<Uint8Array>;

function iteratorOf(sources: AnySource): Iterator<Uint8Array> | AsyncIterator<Uint8Array> {
  if (sources && typeof (sources as AsyncIterable<Uint8Array>)[Symbol.asyncIterator] === 'function')
    return (sources as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]();
  if (sources && typeof (sources as Iterable<Uint8Array>)[Symbol.iterator] === 'function')
    return (sources as Iterable<Uint8Array>)[Symbol.iterator]();
  throw new TypeError('sources must be an iterable or an async iterable');
}

export async function* runBatch(
  host: BatchHost,
  sources: AnySource,
  options: PdfPoolBatchOptions = {}
): AsyncGenerator<PdfBatchItem, void, undefined> {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw new TypeError('options must be an object');
  const { ordered = true, ...documentOptions } = options;
  if (typeof ordered !== 'boolean') throw new TypeError('ordered must be boolean');
  // Invalid options would fail every document, also of a source without an end.
  host.check(documentOptions);
  const signal = documentOptions.signal;
  const iterator = iteratorOf(sources);
  const batch = {};
  // Completed items that the consumer did not take yet: by index in order, or in arrival order.
  const byIndex = new Map<number, PdfBatchItem>();
  const arrived: PdfBatchItem[] = [];
  let nextIndex = 0;
  let nextToYield = 0;
  let inFlight = 0;
  let exhausted = false;
  let sourceError: { readonly error: unknown } | undefined;
  /** No document can be converted any more: the pool closed or failed, or the signal aborted. */
  let stopped: { readonly error: unknown } | undefined;
  /** A source that the batch read and did not submit yet. */
  let held: { readonly source: Uint8Array } | undefined;
  let wake: (() => void) | undefined;
  const wakeUp = (): void => {
    const resolve = wake;
    wake = undefined;
    resolve?.();
  };
  // An async producer may wait for the consumer to process the previous PDF.
  // Keep one read pending and let results, aborts, and pool closure wake the loop.
  let reading = false;
  let finished = false;
  const readSource = async (): Promise<void> => {
    reading = true;
    try {
      const step = await iterator.next();
      if (finished || stopped) return;
      if (step.done) exhausted = true;
      // Another caller can take the free place while the read waits, so check again.
      else held = { source: step.value };
    } catch (error) {
      exhausted = true;
      sourceError = { error };
    } finally {
      reading = false;
      wakeUp();
    }
  };
  const removeListener = host.onSettled(wakeUp);
  // An abort can come while the batch waits and no document of it settles.
  try {
    signal?.addEventListener('abort', wakeUp, { once: true });
  } catch {
    // The batch still checks the signal each time it wakes.
  }
  const record = (item: PdfBatchItem): void => {
    if (finished) return;
    if (ordered) byIndex.set(item.index, item);
    else arrived.push(item);
    wakeUp();
  };
  try {
    for (;;) {
      for (;;) {
        const item = ordered ? byIndex.get(nextToYield) : arrived.shift();
        if (!item) break;
        if (ordered) byIndex.delete(nextToYield++);
        inFlight -= 1;
        yield item;
      }
      // Once the sources ended, nothing is left to stop: the batch gives its last items.
      if (!stopped && !exhausted) {
        const error = host.stopError(signal);
        if (error !== undefined) {
          stopped = { error };
          // A source that the batch read and did not submit is dropped.
          held = undefined;
        }
      }
      if ((exhausted || stopped) && inFlight === 0 && !held) {
        if (stopped) throw stopped.error;
        if (sourceError) throw sourceError.error;
        return;
      }
      if (stopped) {
        // Wait for the documents in conversion; their items come before the error.
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        continue;
      }
      if (held && host.hasCapacity()) {
        const index = nextIndex++;
        const source = held.source;
        held = undefined;
        inFlight += 1;
        // `submit` decides in the same turn as the capacity check, so it does not refuse.
        host.submit(source, documentOptions, batch).then(
          (result) => record({ index, ok: true, result }),
          (error: unknown) => record({ index, ok: false, error })
        );
        continue;
      }
      if (!reading && !held && !exhausted && inFlight < host.readAhead && host.hasCapacity()) {
        void readSource();
        continue;
      }
      // Wait for a source, a result of this batch, or a free place in the pool.
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    }
  } finally {
    finished = true;
    removeListener();
    try {
      signal?.removeEventListener('abort', wakeUp);
    } catch {
      // A signal-like object that throws cannot stop the clean-up.
    }
    wake = undefined;
    // A pending source read may outlive the batch. Release any buffered PDFs.
    byIndex.clear();
    arrived.length = 0;
    host.cancelQueued(batch);
    if (!exhausted) {
      try {
        const closing = iterator.return?.();
        // Async generators queue return() behind next(), which may never resolve.
        if (reading) void Promise.resolve(closing).catch(() => undefined);
        else await closing;
      } catch {
        // The batch stopped; an error of the sources while they close does not matter.
      }
    }
  }
}
