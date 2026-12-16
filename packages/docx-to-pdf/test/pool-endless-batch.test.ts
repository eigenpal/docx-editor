/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A batch of the PDF export pool over sources without an end. Each test has its own pool, so that
// one test starts at most two worker threads within its budget.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import {
  createPdfExportPool,
  PdfPoolError,
  type PdfBatchItem,
  type PdfExportPool,
} from '../src/index.ts';
import { docx, paragraph } from './fixture.ts';

// A worker start loads the engine and warms it. On a shared CI runner, it takes about ten times
// as long as on a developer machine. This budget leaves room for that and still catches a hang.
setDefaultTimeout(60_000);

const OPTIONS = { useSystemFonts: false } as const;
const small = docx(paragraph('Small'));
const pools: PdfExportPool[] = [];
function pool(options: Parameters<typeof createPdfExportPool>[0]): PdfExportPool {
  const created = createPdfExportPool(options);
  pools.push(created);
  return created;
}
afterEach(async () => {
  await Promise.all(pools.splice(0).map((created) => created.close({ force: true })));
});

async function collect(items: AsyncIterable<PdfBatchItem>): Promise<PdfBatchItem[]> {
  const all: PdfBatchItem[] = [];
  for await (const item of items) all.push(item);
  return all;
}
/** The rejection of `promise`, or undefined when it resolves. */
async function caught(promise: Promise<unknown>): Promise<any> {
  return promise.then(
    () => undefined,
    (error: unknown) => error
  );
}
/** The `reason` of the pool's own cause of `error`, or undefined. */
function reasonOf(error: unknown): string | undefined {
  const cause = (error as { cause?: unknown } | undefined)?.cause;
  return cause instanceof PdfPoolError ? cause.reason : undefined;
}
/** Sources without an end that count their reads and their `return()` calls. */
function endlessSources(): Iterable<Uint8Array> & { read(): number; closed(): number } {
  let read = 0;
  let closed = 0;
  return {
    [Symbol.iterator]: () => ({
      next: () => {
        read += 1;
        return { done: false, value: small };
      },
      return: () => {
        closed += 1;
        return { done: true, value: undefined };
      },
    }),
    read: () => read,
    closed: () => closed,
  };
}

describe('PDF export pool batch over endless sources', () => {
  test('a pending source read does not block a completed PDF or cancellation', async () => {
    const open = pool({ workers: 0, warmUp: false, defaults: OPTIONS });
    const controller = new AbortController();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reading = false;
    let confirmClose!: () => void;
    const closed = new Promise<void>((resolve) => {
      confirmClose = resolve;
    });
    async function* sources(): AsyncGenerator<Uint8Array> {
      try {
        yield small;
        // The producer waits for the consumer to acknowledge the first PDF.
        reading = true;
        await gate;
        yield small;
      } finally {
        confirmClose();
      }
    }
    const batch = open.exportMany(sources(), { signal: controller.signal });
    try {
      expect(await batch.next()).toMatchObject({ value: { index: 0, ok: true } });
      expect(reading).toBe(true);
      controller.abort();
      // The async generator queues return() behind next(). Do not wait for either.
      expect(await caught(batch.next())).toMatchObject({ code: 'aborted' });
    } finally {
      release();
      await batch.return();
    }
    await closed;
    expect(open.stats().completed).toBe(1);
  }, 10_000);

  test('closing the pool wakes a batch that waits for its first source', async () => {
    const open = pool({ workers: 0, warmUp: false });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    async function* sources(): AsyncGenerator<Uint8Array> {
      queueMicrotask(() => void open.close());
      await gate;
      yield small;
    }
    try {
      expect(await caught(collect(open.exportMany(sources())))).toMatchObject({ code: 'disposed' });
    } finally {
      release();
    }
  }, 5000);

  test('the batch stops when the pool closes', async () => {
    const sources = endlessSources();
    const workers = pool({ workers: 1, defaults: OPTIONS });
    await workers.ready();
    const items: PdfBatchItem[] = [];
    let closing: Promise<void> | undefined;
    const error = await caught(
      (async () => {
        for await (const item of workers.exportMany(sources)) {
          items.push(item);
          closing ??= workers.close();
        }
      })()
    );
    await closing;
    expect(error).toMatchObject({ code: 'disposed' });
    expect(reasonOf(error)).toBe('poolClosed');
    expect(sources.closed()).toBe(1);
    // Every document the batch submitted gives an item before the error.
    expect(items.map((item) => item.index)).toEqual(items.map((_, index) => index));
    expect(sources.read()).toBeLessThanOrEqual(items.length + 1);
  });

  test('the batch reads none when its signal aborted before it starts', async () => {
    const sources = endlessSources();
    // No document converts, so the pool starts no worker.
    const open = pool({ workers: 1, warmUp: false, defaults: OPTIONS });
    const controller = new AbortController();
    controller.abort(new Error('stop the batch'));
    const aborted = await caught(collect(open.exportMany(sources, { signal: controller.signal })));
    expect(aborted).toMatchObject({ code: 'aborted' });
    expect(aborted.cause).toMatchObject({ message: 'stop the batch' });
    expect(sources.read()).toBe(0);
    expect(sources.closed()).toBe(1);
    // Invalid options throw before the batch reads a source.
    expect(await caught(collect(open.exportMany(sources, { maxPages: 0 })))).toBeInstanceOf(
      RangeError
    );
    expect(sources.read()).toBe(0);
    expect(open.stats().workers).toBe(0);
  });

  test('the batch stops when its signal aborts during conversion', async () => {
    const sources = endlessSources();
    const open = pool({ workers: 1, defaults: OPTIONS });
    await open.ready();
    // An abort while documents convert gives their items, then the error.
    const later = new AbortController();
    const seen: PdfBatchItem[] = [];
    const stoppedLater = await caught(
      (async () => {
        for await (const item of open.exportMany(sources, { signal: later.signal })) {
          seen.push(item);
          later.abort();
        }
      })()
    );
    expect(stoppedLater).toMatchObject({ code: 'aborted' });
    expect(seen.length).toBeGreaterThanOrEqual(1);
    expect(sources.closed()).toBe(1);
    expect((await open.exportPdf(small)).pageCount).toBe(1);
  });
});
