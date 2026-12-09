/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  createPdfExportPool,
  exportPdf,
  exportPdfBatch,
  ExportResourceError,
  PdfDocumentOpenError,
  PdfEncodingError,
  PdfPageLimitError,
  PdfPoolError,
  PdfPoolQueueFullError,
  warmUpPdfExport,
  type PdfBatchItem,
  type PdfExportPool,
  type PdfExportPoolStats,
} from '../src/index.ts';
import { timerDelay, workerExecArgv, workerStartError, workerStoppedError } from '../src/pool.ts';
import { workerResourceLimits } from '../src/pool-options.ts';
import {
  decodeError,
  decodeErrorSafely,
  encodeError,
  isWorkerMessage,
  ownedCopy,
  retainedHeapBytes,
  stringOf,
} from '../src/pool-protocol.ts';
import { docx, paragraph } from './fixture.ts';

setDefaultTimeout(30_000);

const OPTIONS = { useSystemFonts: false } as const;
const pools: PdfExportPool[] = [];
function pool(options: Parameters<typeof createPdfExportPool>[0]): PdfExportPool {
  const created = createPdfExportPool(options);
  pools.push(created);
  return created;
}
afterEach(async () => {
  await Promise.all(pools.splice(0).map((created) => created.close({ force: true })));
});

const small = docx(paragraph('Small'));
const twoPages = docx(
  paragraph('First') + '<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>Second</w:t></w:r></w:p>'
);
/** Enough text that layout runs for longer than a short deadline. */
const long = docx(
  Array.from({ length: 4000 }, (_, index) =>
    paragraph(`Paragraph ${index}. ${'The parties agree to the terms of this section. '.repeat(6)}`)
  ).join('')
);
const moduleUrl = (name: string): URL => new URL(`./${name}`, import.meta.url);

async function collect(items: AsyncIterable<PdfBatchItem>): Promise<PdfBatchItem[]> {
  const all: PdfBatchItem[] = [];
  for await (const item of items) all.push(item);
  return all;
}
/** The `reason` of the pool's own cause of `error`, or undefined. */
function reasonOf(error: unknown): string | undefined {
  const cause = (error as { cause?: unknown } | undefined)?.cause;
  return cause instanceof PdfPoolError ? cause.reason : undefined;
}
async function caught(promise: Promise<unknown>): Promise<any> {
  return promise.then(
    () => undefined,
    (error: unknown) => error
  );
}
/** Counts the abort listeners of `signal` that the code under test adds and removes. */
function countListeners(signal: AbortSignal): () => number {
  const live = new Set<unknown>();
  const add = signal.addEventListener.bind(signal);
  const remove = signal.removeEventListener.bind(signal);
  signal.addEventListener = ((type: string, listener: () => void, options?: unknown) => {
    if (type === 'abort') live.add(listener);
    add(type, listener, options as AddEventListenerOptions);
  }) as typeof signal.addEventListener;
  signal.removeEventListener = ((type: string, listener: () => void, options?: unknown) => {
    if (type === 'abort') live.delete(listener);
    remove(type, listener, options as EventListenerOptions);
  }) as typeof signal.removeEventListener;
  return () => live.size;
}
/** Polls the pool's counts until `check` holds. */
async function until(
  target: PdfExportPool,
  check: (stats: PdfExportPoolStats) => boolean,
  timeoutMs = 20_000
): Promise<void> {
  const end = performance.now() + timeoutMs;
  while (!check(target.stats())) {
    if (performance.now() > end) throw new Error(`timed out: ${JSON.stringify(target.stats())}`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

describe('PDF export pool', () => {
  test('a worker gives the bytes and the report of a conversion in the calling thread', async () => {
    const input = docx(paragraph('Pooled'));
    const direct = await exportPdf(input, OPTIONS);
    const workers = pool({ workers: 1, defaults: OPTIONS });
    await workers.ready();
    const pooled = await workers.exportPdf(input);
    expect(pooled.bytes).toEqual(direct.bytes);
    expect(pooled.pageCount).toBe(1);
    expect(pooled.diagnostics).toEqual(direct.diagnostics);
    expect(pooled.fontResolution).toEqual(direct.fontResolution);
    expect(workers.stats()).toMatchObject({ workers: 1, active: 0, queued: 0, completed: 1 });
  });

  test('an error keeps its class and fields across the thread', async () => {
    const workers = pool({ workers: 1, warmUp: false, defaults: OPTIONS });
    const open = await caught(workers.exportPdf(new Uint8Array([1, 2, 3])));
    expect(open).toBeInstanceOf(PdfDocumentOpenError);
    const pages = await caught(workers.exportPdf(twoPages, { maxPages: 1 }));
    expect(pages).toBeInstanceOf(PdfPageLimitError);
    expect(pages).toMatchObject({ code: 'pageLimitExceeded', limit: 1, actual: 2 });
    expect(typeof pages.stack).toBe('string');
    expect(workers.stats()).toMatchObject({ failed: 2, replacedWorkers: 0 });
  });

  test('an error of another class keeps its name, message, code, stack, and cause', () => {
    class CustomError extends Error {
      readonly code = 'E_CUSTOM';
      constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = 'CustomError';
      }
    }
    const original = new CustomError('outer', { cause: new RangeError('inner') });
    const decoded = decodeError(structuredClone(encodeError(original)));
    expect(decoded).not.toBeInstanceOf(PdfEncodingError);
    expect(decoded.constructor).toBe(Error);
    expect(decoded).toMatchObject({ name: 'CustomError', message: 'outer', code: 'E_CUSTOM' });
    expect(decoded.stack).toBe(original.stack!);
    expect(decoded.cause).toBeInstanceOf(RangeError);
    expect((decoded.cause as Error).message).toBe('inner');
    const resource = new ExportResourceError('layoutFailed', 'failed', { cause: new Error('why') });
    const back = decodeError(structuredClone(encodeError(resource)));
    expect(back).toBeInstanceOf(ExportResourceError);
    expect((back.cause as Error).message).toBe('why');
    expect(decodeError(encodeError('text'))).toMatchObject({ name: 'Error', message: 'text' });
  });

  test('a batch gives each result in input order and continues after a failure', async () => {
    const inputs = [docx(paragraph('A')), new Uint8Array([0]), docx(paragraph('C')), twoPages];
    const workers = pool({ workers: 2, warmUp: false, defaults: OPTIONS });
    const items = await collect(workers.exportMany(inputs));
    expect(items.map((item) => [item.index, item.ok])).toEqual([
      [0, true],
      [1, false],
      [2, true],
      [3, true],
    ]);
    expect(items[3]).toMatchObject({ result: { pageCount: 2 } });
    expect(workers.stats().workers).toBeLessThanOrEqual(2);
  });

  test('a batch waits for room in the queue instead of refusing, also beside another batch', async () => {
    const workers = pool({ workers: 2, maxQueue: 0, defaults: OPTIONS });
    await workers.ready();
    const [first, second] = await Promise.all([
      collect(workers.exportMany(Array(6).fill(small))),
      collect(workers.exportMany(Array(6).fill(small))),
    ]);
    for (const items of [first, second]) {
      expect(items.map((item) => item.ok)).toEqual(Array(6).fill(true));
      expect(items.map((item) => item.index)).toEqual([0, 1, 2, 3, 4, 5]);
    }
    expect(workers.stats()).toMatchObject({ completed: 12, rejected: 0, failed: 0 });
  });

  test('an unordered batch gives each result when it completes', async () => {
    const workers = pool({ workers: 2, defaults: OPTIONS });
    await workers.ready();
    const items = await collect(
      workers.exportMany([twoPages, long, small, small], { ordered: false, maxPages: 1 })
    );
    expect(items.map((item) => item.index).sort()).toEqual([0, 1, 2, 3]);
    // The long document completes after the small ones that started later.
    expect(items.at(-1)!.index).toBe(1);
    expect(items.find((item) => item.index === 0)).toMatchObject({ ok: false });
    const batch = await collect(
      exportPdfBatch([small, small], { workers: 1, ordered: false, defaults: OPTIONS })
    );
    expect(batch.map((item) => item.index).sort()).toEqual([0, 1]);
  });

  test('a consumer that stops early cancels the queued documents of its batch', async () => {
    const workers = pool({ workers: 1, defaults: OPTIONS });
    await workers.ready();
    let closedSources = false;
    function* sources(): Generator<Uint8Array> {
      try {
        for (;;) yield small;
      } finally {
        closedSources = true;
      }
    }
    for await (const item of workers.exportMany(sources())) {
      expect(item).toMatchObject({ index: 0, ok: true });
      break;
    }
    expect(closedSources).toBe(true);
    expect(workers.stats().queued).toBe(0);
    await until(workers, (stats) => stats.active === 0);
    expect((await workers.exportPdf(small)).pageCount).toBe(1);

    let closedBatch = false;
    async function* batchSources(): AsyncGenerator<Uint8Array> {
      try {
        for (;;) yield small;
      } finally {
        closedBatch = true;
      }
    }
    for await (const item of exportPdfBatch(batchSources(), { workers: 1, defaults: OPTIONS })) {
      expect(item.ok).toBe(true);
      break;
    }
    expect(closedBatch).toBe(true);
  });

  test('a batch gives the results it read before the sources throw, then throws', async () => {
    const workers = pool({ workers: 2, defaults: OPTIONS });
    function* sources(): Generator<Uint8Array> {
      yield small;
      yield twoPages;
      throw new Error('sources failed');
    }
    const items: PdfBatchItem[] = [];
    const error = await caught(
      (async () => {
        for await (const item of workers.exportMany(sources())) items.push(item);
      })()
    );
    expect(error).toMatchObject({ message: 'sources failed' });
    expect(items.map((item) => [item.index, item.ok])).toEqual([
      [0, true],
      [1, true],
    ]);
  });

  test('exportPdfBatch converts with a temporary pool', async () => {
    async function* sources(): AsyncGenerator<Uint8Array> {
      yield docx(paragraph('One'));
      yield twoPages;
    }
    const items = await collect(exportPdfBatch(sources(), { workers: 1, defaults: OPTIONS }));
    expect(items.map((item) => item.ok && item.result.pageCount)).toEqual([1, 2]);
  });

  test('a shared signal keeps no listener after its documents settle', async () => {
    const workers = pool({ workers: 2, defaults: OPTIONS });
    await workers.ready();
    const controller = new AbortController();
    const listeners = countListeners(controller.signal);
    for (let index = 0; index < 10; index += 1)
      await workers.exportPdf(small, { signal: controller.signal });
    // These wait in the queue first, then run.
    await Promise.all(
      Array.from({ length: 10 }, () => workers.exportPdf(small, { signal: controller.signal }))
    );
    expect(listeners()).toBe(0);
    const items = await collect(
      workers.exportMany(Array(6).fill(small), { signal: controller.signal })
    );
    expect(items.every((item) => item.ok)).toBe(true);
    expect(listeners()).toBe(0);
  });

  test('the pool sends its own copy of exactly the bytes of the view', async () => {
    const big = new Uint8Array(small.byteLength + 32 * 1024 * 1024);
    big.set(small, 1024);
    const view = big.subarray(1024, 1024 + small.byteLength);
    const pooled = Buffer.from('abc');
    for (const source of [view, pooled, new Uint8Array(new SharedArrayBuffer(8), 2, 4)]) {
      const copy = ownedCopy(source);
      expect(copy.buffer).toBeInstanceOf(ArrayBuffer);
      expect(copy.buffer.byteLength).toBe(source.byteLength);
      expect(copy.buffer).not.toBe(source.buffer);
      expect(copy).toEqual(new Uint8Array(source));
    }
    const workers = pool({ workers: 1, defaults: OPTIONS });
    expect((await workers.exportPdf(view)).pageCount).toBe(1);
    expect((await workers.exportPdf(Buffer.from(small))).pageCount).toBe(1);
    expect(new Uint8Array(view)).toEqual(new Uint8Array(small));
    expect(big.byteLength).toBe(small.byteLength + 32 * 1024 * 1024);
  });

  test('workers: 0 converts in the calling thread with the same results', async () => {
    const input = docx(paragraph('Inline'));
    const direct = await exportPdf(input, OPTIONS);
    const inline = pool({ workers: 0, defaults: OPTIONS });
    const controller = new AbortController();
    const first = inline.exportPdf(input);
    const second = inline.exportPdf(input);
    const cancelled = caught(inline.exportPdf(input, { signal: controller.signal }));
    controller.abort();
    expect((await first).bytes).toEqual(direct.bytes);
    expect((await second).bytes).toEqual(direct.bytes);
    expect(await cancelled).toMatchObject({ code: 'aborted' });
    expect(inline.stats()).toMatchObject({ workers: 0, completed: 2, failed: 1 });
  });

  test('workers: 0 with warm-up loads the options module and warms when the pool starts', async () => {
    const global = globalThis as { __pdfPoolProbeLoaded?: boolean };
    delete global.__pdfPoolProbeLoaded;
    const inline = pool({ workers: 0, optionsModule: moduleUrl('pool-probe-module.mjs') });
    await inline.ready();
    expect(global.__pdfPoolProbeLoaded === true).toBe(true);
  });

  test('the options module gives options in each worker, and defaults and documents replace them', async () => {
    const workers = pool({
      workers: 1,
      warmUp: false,
      optionsModule: moduleUrl('pool-options-module.mjs'),
    });
    expect(await caught(workers.exportPdf(twoPages))).toBeInstanceOf(PdfPageLimitError);
    expect((await workers.exportPdf(twoPages, { maxPages: 5 })).pageCount).toBe(2);
    // An absolute path works as well as a URL, and `defaults` replace the module's options.
    const byPath = pool({
      workers: 1,
      warmUp: false,
      defaults: { maxPages: 5 },
      optionsModule: fileURLToPath(moduleUrl('pool-options-module.mjs')),
    });
    expect((await byPath.exportPdf(twoPages)).pageCount).toBe(2);
    expect(await caught(byPath.exportPdf(twoPages, { maxPages: 1 }))).toBeInstanceOf(
      PdfPageLimitError
    );
  });

  test('a failing options module fails the pool with its own error, in a worker and inline', async () => {
    const messages: string[] = [];
    for (const workers of [1, 0]) {
      const failing = pool({ workers, optionsModule: moduleUrl('pool-failing-module.mjs') });
      const ready = await caught(failing.ready());
      const queued = await caught(failing.exportPdf(small));
      const later = await caught(failing.exportPdf(small));
      for (const error of [ready, queued, later]) {
        expect(error.constructor).toBe(Error);
        expect(error).not.toBeInstanceOf(PdfEncodingError);
        messages.push(`${error.name}: ${error.message}`);
      }
      expect(failing.stats().workers).toBe(0);
    }
    expect(new Set(messages)).toEqual(new Set(['Error: options module failed on purpose']));
    const missing = pool({ workers: 1, optionsModule: moduleUrl('pool-missing-module.mjs') });
    expect((await caught(missing.ready())).message).toContain('pool-missing-module');
  });

  test('defaults and documents accept only options that can cross threads', async () => {
    const workers = pool({ workers: 1, warmUp: false });
    const refused = workers.exportPdf(small, { onFontResolution: () => undefined } as never);
    expect(await caught(refused)).toMatchObject({
      name: 'TypeError',
      message: "onFontResolution cannot go to a worker thread; give it in the pool's optionsModule",
    });
    expect(await caught(workers.exportPdf(small, { colour: 'red' } as never))).toMatchObject({
      name: 'TypeError',
      message: 'unknown option "colour"',
    });
    expect(() => createPdfExportPool({ defaults: { fonts: [] } as never })).toThrow(
      "fonts cannot go to a worker thread; give it in the pool's optionsModule"
    );
    expect(() => createPdfExportPool({ defaults: { colour: 'red' } as never })).toThrow(
      new TypeError('unknown option "colour"')
    );
    expect(() =>
      createPdfExportPool({ defaults: { signal: new AbortController().signal } as never })
    ).toThrow(TypeError);
    expect(() => createPdfExportPool({ workers: 65 })).toThrow(RangeError);
    expect(() => createPdfExportPool({ defaults: { maxPages: 0 } })).toThrow(RangeError);
    expect(() => createPdfExportPool({ maxQueueWaitMs: 0 })).toThrow(RangeError);
  });

  test('warm-up starts every worker when the pool starts, and only then', async () => {
    expect(pool({ workers: 2, defaults: OPTIONS }).stats().workers).toBe(2);
    expect(pool({ workers: 2, warmUp: false }).stats().workers).toBe(0);
  });

  test('cancellation stops a document in conversion and the pool continues', async () => {
    const workers = pool({ workers: 1, defaults: OPTIONS });
    await workers.ready();
    const controller = new AbortController();
    const running = workers.exportPdf(long, { signal: controller.signal });
    const waiting = workers.exportPdf(small);
    await until(workers, (stats) => stats.active === 1);
    controller.abort(new Error('stop'));
    const error = await caught(running);
    expect(error).toBeInstanceOf(ExportResourceError);
    expect(error).toMatchObject({ code: 'aborted' });
    // A cancellation keeps the signal's reason as its cause.
    expect(error.cause).toMatchObject({ message: 'stop' });
    expect((await waiting).pageCount).toBe(1);
    expect(workers.stats()).toMatchObject({ replacedWorkers: 1, active: 0 });
  });

  test('the deadline stops a document that stays in one long step', async () => {
    const workers = pool({ workers: 1, defaults: OPTIONS });
    await workers.ready();
    const error = await caught(workers.exportPdf(long, { timeoutMs: 20 }));
    expect(error).toBeInstanceOf(ExportResourceError);
    expect(error).toMatchObject({ code: 'timedOut' });
    expect(reasonOf(error)).toBe('conversionTimeout');
    expect((await workers.exportPdf(docx(paragraph('After')))).pageCount).toBe(1);
  });

  test('a document that waits longer than maxQueueWaitMs rejects', async () => {
    const workers = pool({ workers: 1, maxQueueWaitMs: 30, defaults: OPTIONS });
    await workers.ready();
    const controller = new AbortController();
    const running = workers.exportPdf(long, { signal: controller.signal });
    const waiting = await caught(workers.exportPdf(small));
    expect(waiting).toBeInstanceOf(ExportResourceError);
    expect(waiting).toMatchObject({ code: 'timedOut' });
    expect(waiting.message).toContain('waited in the PDF export pool queue');
    expect(reasonOf(waiting)).toBe('queueWaitTimeout');
    controller.abort();
    await caught(running);
    expect(workers.stats()).toMatchObject({ timedOut: 1, failed: 2 });
  });

  test('a full queue refuses a document, and a closed pool refuses every document', async () => {
    const workers = pool({ workers: 1, warmUp: false, maxQueue: 1, defaults: OPTIONS });
    const accepted = [workers.exportPdf(small), workers.exportPdf(small)];
    const full = await caught(workers.exportPdf(small));
    expect(full).toBeInstanceOf(PdfPoolQueueFullError);
    expect(full).toMatchObject({ code: 'poolQueueFull', limit: 1 });
    expect(full.message).toBe(
      'The PDF export pool is full: every worker is busy and the queue is at its limit (maxQueue: 1)'
    );
    await Promise.all(accepted);
    await workers.close();
    const disposed = await caught(workers.exportPdf(small));
    expect(disposed).toMatchObject({ code: 'disposed' });
    expect(reasonOf(disposed)).toBe('poolClosed');
    const none = pool({ workers: 1, warmUp: false, maxQueue: 0, defaults: OPTIONS });
    const first = none.exportPdf(small);
    expect(await caught(none.exportPdf(small))).toBeInstanceOf(PdfPoolQueueFullError);
    await first;
    expect(none.stats()).toMatchObject({ completed: 1, rejected: 1, failed: 0 });
  });

  test('the counts follow each way a document can end', async () => {
    const workers = pool({ workers: 1, warmUp: false, maxQueue: 1, defaults: OPTIONS });
    const running = new AbortController();
    const waiting = new AbortController();
    const first = workers.exportPdf(long, { signal: running.signal });
    const second = workers.exportPdf(small, { signal: waiting.signal });
    expect(await caught(workers.exportPdf(small))).toBeInstanceOf(PdfPoolQueueFullError);
    expect(workers.stats()).toMatchObject({ queued: 2, rejected: 1 });
    waiting.abort();
    expect(await caught(second)).toMatchObject({ code: 'aborted' });
    await until(workers, (stats) => stats.active === 1);
    running.abort();
    expect(await caught(first)).toMatchObject({ code: 'aborted' });
    expect(await caught(workers.exportPdf(long, { timeoutMs: 20 }))).toMatchObject({
      code: 'timedOut',
    });
    await workers.exportPdf(small);
    const last = workers.exportPdf(small);
    const refused = workers.exportPdf(small);
    await until(workers, (stats) => stats.active === 1);
    const closing = workers.close();
    expect(await caught(refused)).toMatchObject({ code: 'aborted' });
    await last;
    await closing;
    const stats = workers.stats();
    expect(stats).toMatchObject({
      workers: 0,
      active: 0,
      queued: 0,
      completed: 2,
      failed: 4,
      rejected: 1,
      timedOut: 1,
    });
    expect(stats.replacedWorkers).toBeGreaterThanOrEqual(1);
  });

  test('close lets documents in conversion complete and refuses those that wait', async () => {
    const workers = pool({ workers: 1, defaults: OPTIONS });
    await workers.ready();
    const order: string[] = [];
    const active = workers.exportPdf(small).then(() => order.push('active'));
    const queued = caught(workers.exportPdf(small));
    const closing = workers.close().then(() => order.push('closed'));
    expect(workers.close()).toBe(workers.close());
    const refused = await queued;
    expect(refused).toMatchObject({ code: 'aborted' });
    expect(reasonOf(refused)).toBe('poolClosed');
    await Promise.all([active, closing]);
    expect(order).toEqual(['active', 'closed']);
    expect(workers.stats().workers).toBe(0);
    expect(await caught(workers.ready())).toMatchObject({ code: 'disposed' });
  });

  test('close with force stops documents in conversion now', async () => {
    const workers = pool({ workers: 1, defaults: OPTIONS });
    await workers.ready();
    const running = caught(workers.exportPdf(long));
    await until(workers, (stats) => stats.active === 1);
    const drain = workers.close();
    const force = workers.close({ force: true });
    expect(force).toBe(drain);
    const stopped = await running;
    expect(stopped).toMatchObject({ code: 'aborted' });
    expect(reasonOf(stopped)).toBe('poolClosed');
    await Promise.all([drain, force]);
    expect(workers.stats()).toMatchObject({ workers: 0, active: 0, failed: 1 });
  });

  test('ready settles when the pool closes while its workers start', async () => {
    const workers = pool({ workers: 2, defaults: OPTIONS });
    const ready = caught(workers.ready());
    await workers.close();
    expect(await ready).toMatchObject({ code: 'disposed' });
    expect(workers.stats().workers).toBe(0);
  });

  test('a worker is replaced after its document limit or its heap limit', async () => {
    for (const limit of [{ maxJobsPerWorker: 1 }, { maxWorkerHeapBytes: 1 }]) {
      const workers = pool({ workers: 1, warmUp: false, defaults: OPTIONS, ...limit });
      await workers.exportPdf(small);
      await workers.exportPdf(small);
      expect(workers.stats()).toMatchObject({ completed: 2, replacedWorkers: 2 });
    }
    // The input and output of the document do not count as heap the worker keeps.
    const heap = { total_heap_size: 50, external_memory: 80 };
    expect(retainedHeapBytes(heap, 60)).toBe(70);
    expect(retainedHeapBytes(heap, 500)).toBe(0);
  });

  test('a worker that runs out of memory gives an error that names resourceLimits', () => {
    const cause = Object.assign(new Error('JS heap out of memory'), {
      code: 'ERR_WORKER_OUT_OF_MEMORY',
    });
    const error = workerStoppedError(cause);
    expect(error).toBeInstanceOf(ExportResourceError);
    expect(error.code).toBe('layoutFailed');
    expect(error.message).toContain('ran out of memory');
    expect(error.message).toContain('resourceLimits');
    expect(reasonOf(error)).toBe('workerOutOfMemory');
    expect((error.cause as PdfPoolError).cause).toBe(cause);
    const stopped = workerStoppedError(new Error('exit code 3'));
    expect(stopped.message).toContain('stopped');
    expect(reasonOf(stopped)).toBe('workerStopped');
    // A worker that runs out of memory while it starts names resourceLimits too.
    const start = workerStartError(cause);
    expect(start.message).toContain('resourceLimits');
    expect(start.message).not.toContain('workers: 0');
    expect(reasonOf(start)).toBe('workerStartFailed');
    // A thrown value that `String()` cannot convert still gives a message.
    expect(workerStoppedError(Object.create(null)).message).toBe(
      'The PDF export worker stopped: [object Object]'
    );
  });

  test('a worker that fails while idle is replaced after a growing delay', async () => {
    const channel = `pdf-pool-test-${process.pid}-${Date.now()}`;
    const workers = pool({
      workers: 1,
      optionsModule: new URL(`./pool-exit-module.mjs?channel=${channel}`, import.meta.url),
    });
    const sender = new BroadcastChannel(channel);
    try {
      for (const delay of [100, 200, 400]) {
        await workers.ready();
        // The clock starts before the worker stops. A poll on a busy machine sees the stop
        // late, and a clock started there would read less than the delay.
        const asked = performance.now();
        sender.postMessage('exit');
        await until(workers, (stats) => stats.workers === 0);
        await until(workers, (stats) => stats.workers === 1);
        expect(performance.now() - asked).toBeGreaterThanOrEqual(delay - 5);
      }
      expect(workers.stats().replacedWorkers).toBe(3);
    } finally {
      sender.close();
    }
  });

  test('a pool whose workers never start fails after a few tries', async () => {
    const started = performance.now();
    const workers = pool({
      workers: 1,
      optionsModule: new URL('./pool-exit-module.mjs?onload', import.meta.url),
    });
    const queued = caught(workers.exportPdf(small));
    const error = await caught(workers.ready());
    expect(error).toBeInstanceOf(ExportResourceError);
    expect(error.message).toContain('did not start');
    expect(reasonOf(error)).toBe('workerStartFailed');
    // Three restarts after 100, 200, and 400 ms.
    expect(performance.now() - started).toBeGreaterThanOrEqual(695);
    expect(await queued).toBe(error);
    expect(await caught(workers.exportPdf(small))).toBe(error);
  });

  test('the longest timeoutMs does not end a document after 1 ms', async () => {
    expect(timerDelay(2_147_483_647 + 500)).toBe(2_147_483_647);
    expect(timerDelay(100)).toBe(100);
    const workers = pool({ workers: 1, defaults: OPTIONS });
    await workers.ready();
    expect((await workers.exportPdf(small, { timeoutMs: 2_147_483_647 })).pageCount).toBe(1);
    expect(workers.stats()).toMatchObject({ completed: 1, failed: 0, replacedWorkers: 0 });
  });

  test('resourceLimits accepts only known fields with integers at or above the minimum', () => {
    expect(workerResourceLimits(undefined)).toBeUndefined();
    const given = { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 1 };
    const checked = workerResourceLimits(given);
    expect(checked).toEqual(given);
    expect(checked).not.toBe(given);
    expect(workerResourceLimits({ maxOldGenerationSizeMb: undefined })).toEqual({});
    for (const value of [1, 2, 0.5, -5, 63, 64.5, Number.NaN, Infinity, 2_000_000])
      expect(() =>
        createPdfExportPool({ resourceLimits: { maxOldGenerationSizeMb: value } })
      ).toThrow(
        new RangeError(
          'resourceLimits.maxOldGenerationSizeMb must be an integer from 64 to 1048576'
        )
      );
    expect(() => createPdfExportPool({ resourceLimits: { maxYoungGenerationSizeMb: 0 } })).toThrow(
      new RangeError('resourceLimits.maxYoungGenerationSizeMb must be an integer from 1 to 1048576')
    );
    expect(() =>
      createPdfExportPool({ resourceLimits: { maxOldGenerationSizeMb: '128' as never } })
    ).toThrow(new TypeError('resourceLimits.maxOldGenerationSizeMb must be a number'));
    expect(() => createPdfExportPool({ resourceLimits: { stackSizeMb: 4 } as never })).toThrow(
      new TypeError('unknown resourceLimits field "stackSizeMb"')
    );
    for (const value of [null, 5, []])
      expect(() => createPdfExportPool({ resourceLimits: value as never })).toThrow(
        new TypeError('resourceLimits must be an object')
      );
  });

  test('ready keeps the process alive while the pool waits to start a worker again', () => {
    const script = fileURLToPath(moduleUrl('pool-ready-script.mjs'));
    const commands: string[][] = [[process.execPath, script]];
    // Bun keeps the process alive without the fix, so Node.js runs the script too when present.
    // Node.js reads the engine from its build, so it runs only where that build exists.
    const node = spawnSync('node', ['--version'], { encoding: 'utf8' });
    const engineBuild = new URL('../../core/dist/index.js', import.meta.url);
    if (
      node.status === 0 &&
      Number(/^v(\d+)/.exec(node.stdout)?.[1]) >= 23 &&
      existsSync(engineBuild)
    )
      commands.push(['node', '--experimental-transform-types', '--no-warnings', script]);
    for (const [command, ...args] of commands) {
      const run = spawnSync(command!, args, { encoding: 'utf8', timeout: 20_000 });
      expect({ command, out: run.stdout.trim(), status: run.status }).toEqual({
        command,
        out: 'ready rejected: workerStartFailed',
        status: 0,
      });
    }
  });

  test('a document that stops its worker fails alone, and the next one starts at once', async () => {
    const crash = docx(
      paragraph('Crash', '<w:rPr><w:rFonts w:ascii="Pool Crash" w:hAnsi="Pool Crash"/></w:rPr>')
    );
    const workers = pool({ workers: 1, optionsModule: moduleUrl('pool-crash-module.mjs') });
    await workers.ready();
    for (let round = 0; round < 3; round += 1) {
      const crashed = workers.exportPdf(crash);
      const healthy = workers.exportPdf(small);
      const error = await caught(crashed);
      expect(error).toBeInstanceOf(ExportResourceError);
      expect(error).toMatchObject({ code: 'layoutFailed' });
      expect(reasonOf(error)).toBe('workerStopped');
      // No restart delay: the replacement worker starts in the same turn.
      expect(workers.stats().workers).toBe(1);
      expect((await healthy).pageCount).toBe(1);
    }
    expect(workers.stats()).toMatchObject({ completed: 3, failed: 3, replacedWorkers: 3 });
  });

  test('a signal is checked as exportPdf checks it, and a throwing signal cannot break the pool', async () => {
    const workers = pool({ workers: 1, defaults: OPTIONS });
    await workers.ready();
    for (const signal of [{ aborted: false, addEventListener() {} }, { addEventListener() {} }, 5])
      expect(await caught(workers.exportPdf(small, { signal: signal as never }))).toEqual(
        new TypeError('signal must be an AbortSignal')
      );
    const throwing = {
      aborted: false,
      addEventListener() {},
      removeEventListener() {
        throw new Error('remove failed');
      },
    } as unknown as AbortSignal;
    expect((await workers.exportPdf(small, { signal: throwing })).pageCount).toBe(1);
    expect((await workers.exportPdf(small)).pageCount).toBe(1);
    expect(workers.stats()).toMatchObject({ active: 0, queued: 0 });
  });

  test('a batch over endless sources stops when the pool closes or its signal aborts', async () => {
    let read = 0;
    let closedSources = 0;
    /** Sources without an end that count their reads and their `return()` calls. */
    const endless = (): Iterable<Uint8Array> => ({
      [Symbol.iterator]: () => ({
        next: () => {
          read += 1;
          return { done: false, value: small };
        },
        return: () => {
          closedSources += 1;
          return { done: true, value: undefined };
        },
      }),
    });
    const workers = pool({ workers: 1, defaults: OPTIONS });
    await workers.ready();
    const items: PdfBatchItem[] = [];
    let closing: Promise<void> | undefined;
    const error = await caught(
      (async () => {
        for await (const item of workers.exportMany(endless())) {
          items.push(item);
          closing ??= workers.close();
        }
      })()
    );
    await closing;
    expect(error).toMatchObject({ code: 'disposed' });
    expect(reasonOf(error)).toBe('poolClosed');
    expect(closedSources).toBe(1);
    // Every document the batch submitted gives an item before the error.
    expect(items.map((item) => item.index)).toEqual(items.map((_, index) => index));
    expect(read).toBeLessThanOrEqual(items.length + 1);

    const open = pool({ workers: 1, defaults: OPTIONS });
    const controller = new AbortController();
    controller.abort(new Error('stop the batch'));
    read = 0;
    const aborted = await caught(
      collect(open.exportMany(endless(), { signal: controller.signal }))
    );
    expect(aborted).toMatchObject({ code: 'aborted' });
    expect(aborted.cause).toMatchObject({ message: 'stop the batch' });
    expect(read).toBe(0);
    expect(closedSources).toBe(2);

    // An abort while documents convert gives their items, then the error.
    const later = new AbortController();
    const seen: PdfBatchItem[] = [];
    const stoppedLater = await caught(
      (async () => {
        for await (const item of open.exportMany(endless(), { signal: later.signal })) {
          seen.push(item);
          later.abort();
        }
      })()
    );
    expect(stoppedLater).toMatchObject({ code: 'aborted' });
    expect(seen.length).toBeGreaterThanOrEqual(1);
    expect(closedSources).toBe(3);
    // Invalid options throw before the batch reads a source.
    read = 0;
    expect(await caught(collect(open.exportMany(endless(), { maxPages: 0 })))).toBeInstanceOf(
      RangeError
    );
    expect(read).toBe(0);
    expect((await open.exportPdf(small)).pageCount).toBe(1);
  });

  test('the pool ignores worker messages that are not its own', async () => {
    const workers = pool({ workers: 1, optionsModule: moduleUrl('pool-post-module.mjs') });
    await workers.ready();
    expect((await workers.exportPdf(small)).pageCount).toBe(1);
    expect(workers.stats()).toMatchObject({ completed: 1, failed: 0, replacedWorkers: 0 });
    for (const message of [null, 'text', { type: 'done' }, { type: 'failed' }, { type: 'x' }])
      expect(isWorkerMessage(message)).toBe(false);
    expect(isWorkerMessage({ type: 'done', id: 1, heapBytes: 0, error: { kind: 'error' } })).toBe(
      true
    );
    expect(decodeErrorSafely({ kind: 'fidelity' } as never).message).toContain('cannot read');
    expect(decodeErrorSafely({ kind: 'other' } as never)).toBeInstanceOf(Error);
    expect(stringOf(Object.create(null))).toBe('[object Object]');
  });

  test('an options module that throws a value without a prototype fails the pool with an Error', async () => {
    for (const workers of [1, 0]) {
      const failing = pool({ workers, optionsModule: moduleUrl('pool-throw-module.mjs') });
      const error = await caught(failing.ready());
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toBe('[object Object]');
      expect(await caught(failing.exportPdf(small))).toBe(error);
    }
  });

  test('the pool refuses the internal singleReaderLayout option everywhere', async () => {
    const message = 'singleReaderLayout is not supported by the PDF export pool';
    expect(() => createPdfExportPool({ defaults: { singleReaderLayout: true } as never })).toThrow(
      new TypeError(message)
    );
    const workers = pool({ workers: 0, warmUp: false, defaults: OPTIONS });
    expect(
      await caught(workers.exportPdf(small, { singleReaderLayout: true } as never))
    ).toMatchObject({ name: 'TypeError', message });
    const fromModule = pool({
      workers: 0,
      optionsModule: 'data:text/javascript,export default { singleReaderLayout: true }',
    });
    expect(await caught(fromModule.ready())).toMatchObject({ name: 'TypeError', message });
  });

  test('exportPdfBatch with warmUp undefined starts workers only when documents need them', async () => {
    const global = globalThis as { __pdfPoolLazyProbeLoaded?: boolean };
    delete global.__pdfPoolLazyProbeLoaded;
    const items = await collect(
      exportPdfBatch([], {
        workers: 0,
        warmUp: undefined,
        optionsModule: moduleUrl('pool-lazy-probe-module.mjs'),
      })
    );
    expect(items).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(global.__pdfPoolLazyProbeLoaded === true).toBe(false);
  });

  test('warm-up resolves, never rejects, and later conversions give the same bytes', async () => {
    const input = docx(paragraph('Warm'));
    const before = await exportPdf(input, OPTIONS);
    expect(await warmUpPdfExport(OPTIONS)).toBeUndefined();
    expect(await warmUpPdfExport({ maxPages: -1 })).toBeUndefined();
    expect((await exportPdf(input, OPTIONS)).bytes).toEqual(before.bytes);
  });
});

describe('PDF export pool options, states, and edge cases', () => {
  test('ready settles with warmUp false when a restart timer fires with an empty queue', async () => {
    const workers = pool({
      workers: 1,
      warmUp: false,
      optionsModule: new URL('./pool-exit-module.mjs?onload', import.meta.url),
    });
    const controller = new AbortController();
    const job = caught(workers.exportPdf(small, { signal: controller.signal }));
    // The first start fails, so a restart waits. The only document then leaves the queue.
    await until(workers, (stats) => stats.replacedWorkers === 1);
    controller.abort();
    expect(await job).toMatchObject({ code: 'aborted' });
    await workers.ready();
    expect(workers.stats()).toMatchObject({ state: 'running', workers: 0, queued: 0 });
  });

  test('close with force rejects a document in the calling thread with the pool error', async () => {
    const inline = pool({ workers: 0, defaults: OPTIONS });
    await inline.ready();
    const running = caught(inline.exportPdf(long));
    await until(inline, (stats) => stats.active === 1);
    const closing = inline.close({ force: true });
    const stopped = await running;
    expect(stopped).toBeInstanceOf(ExportResourceError);
    expect(stopped).toMatchObject({ code: 'aborted' });
    expect(stopped.cause).toBeInstanceOf(PdfPoolError);
    expect(reasonOf(stopped)).toBe('poolClosed');
    await closing;
    expect(inline.stats()).toMatchObject({ state: 'closed', active: 0, failed: 1 });
  });

  test('an unknown pool, batch, or close option name throws a TypeError with a hint', async () => {
    expect(() => createPdfExportPool({ workers: 1, timeoutMs: 500 } as never)).toThrow(
      new TypeError('"timeoutMs" is an export option; put it in defaults')
    );
    expect(() => createPdfExportPool({ fonts: [] } as never)).toThrow(
      new TypeError(`"fonts" is an export option; give it in the pool's optionsModule`)
    );
    expect(() => createPdfExportPool({ wokers: 2 } as never)).toThrow(
      new TypeError('unknown pool option "wokers"')
    );
    expect(() => createPdfExportPool({ ordered: false } as never)).toThrow(
      new TypeError('unknown pool option "ordered"')
    );
    const batch = (options: object) => caught(collect(exportPdfBatch([small], options as never)));
    expect(await batch({ workers: 0, maxPages: 3 })).toMatchObject({
      name: 'TypeError',
      message: '"maxPages" is an export option; put it in defaults',
    });
    expect(await batch({ workers: 0, colour: 'red' })).toMatchObject({
      name: 'TypeError',
      message: 'unknown batch option "colour"',
    });
    expect(await batch({ workers: 0, ordered: 'yes' })).toMatchObject({
      name: 'TypeError',
      message: 'ordered must be boolean',
    });
    const workers = pool({ workers: 0, warmUp: false });
    expect(await caught(collect(workers.exportMany([small], { ordered: 1 } as never)))).toEqual(
      new TypeError('ordered must be boolean')
    );
    for (const [options, message] of [
      [{ forse: true }, 'unknown close option "forse"'],
      [{ force: 'yes' }, 'force must be boolean'],
      [null, 'close options must be an object'],
    ] as const) {
      expect(await caught(workers.close(options as never))).toEqual(new TypeError(message));
      // A refused call does not close the pool.
      expect(workers.stats().state).toBe('running');
    }
  });

  test('optionsModule refuses a relative path', () => {
    for (const path of ['./pdf-options.mjs', 'pdf-options.mjs', '../x.mjs'])
      expect(() => createPdfExportPool({ workers: 0, optionsModule: path })).toThrow(
        new TypeError(
          `optionsModule "${path}" is a relative path; pass an absolute path or ` +
            "new URL('./file.mjs', import.meta.url)"
        )
      );
    const absolute = fileURLToPath(moduleUrl('pool-options-module.mjs'));
    expect(() => pool({ workers: 0, warmUp: false, optionsModule: absolute })).not.toThrow();
  });

  test('stats gives the state of the pool: running, closing, closed, or failed', async () => {
    const workers = pool({ workers: 1, defaults: OPTIONS });
    await workers.ready();
    expect(workers.stats().state).toBe('running');
    const active = workers.exportPdf(small);
    await until(workers, (stats) => stats.active === 1);
    const closing = workers.close();
    expect(workers.stats().state).toBe('closing');
    await Promise.all([active, closing]);
    expect(workers.stats().state).toBe('closed');
    const failing = pool({ workers: 1, optionsModule: moduleUrl('pool-failing-module.mjs') });
    await caught(failing.ready());
    expect(failing.stats().state).toBe('failed');
    await failing.close();
    expect(failing.stats().state).toBe('closed');
  });

  test('a full queue in the calling thread does not name workers', async () => {
    const inline = pool({ workers: 0, warmUp: false, maxQueue: 0, defaults: OPTIONS });
    const first = inline.exportPdf(small);
    const full = await caught(inline.exportPdf(small));
    expect(full).toBeInstanceOf(PdfPoolQueueFullError);
    expect(full.message).toBe(
      'The PDF export pool is busy and the queue is at its limit (maxQueue: 0)'
    );
    await first;
  });

  test('error classes of the pool keep their names', () => {
    expect(new PdfPoolError('poolClosed', 'x').name).toBe('PdfPoolError');
    expect(new PdfPoolQueueFullError(1).name).toBe('PdfPoolQueueFullError');
  });

  test('a worker gets the Node.js options of the process without --input-type', () => {
    expect(
      workerExecArgv([
        '--input-type=module',
        '--no-warnings',
        '--input-type',
        'commonjs',
        '-e',
        'x',
      ])
    ).toEqual(['--no-warnings', '-e', 'x']);
  });

  test('a global __filename does not move the worker script', async () => {
    const global = globalThis as { __filename?: unknown };
    const before = Object.getOwnPropertyDescriptor(global, '__filename');
    global.__filename = '/x/y.js';
    try {
      const workers = pool({ workers: 1, defaults: OPTIONS });
      await workers.ready();
      expect((await workers.exportPdf(small)).pageCount).toBe(1);
    } finally {
      if (before) Object.defineProperty(global, '__filename', before);
      else delete global.__filename;
    }
  });
});
