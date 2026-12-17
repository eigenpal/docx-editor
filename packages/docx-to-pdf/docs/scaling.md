# PDF export speed and scaling

The converter uses one thread for each document. This page shows how to keep conversions fast on serverless functions and on long-running servers, how to convert batches, and how to run a worker pool in production.

## Choose a setup

| Deployment | Setup | Why |
| --- | --- | --- |
| Serverless function that serves one request for each instance, such as AWS Lambda or a Next.js route handler | `exportPdf` and `warmUpPdfExport` | An instance converts one document at a time, so worker threads add start time and memory. |
| Serverless function where worker threads or the separate worker file are not available, such as a function bundled into one file | `createPdfExportPool({ workers: 0 })` | The pool converts in the calling thread and keeps the pool interface, the queue limits, and the warm-up. |
| Long-running server or container | One `createPdfExportPool` for the process | Worker threads convert in parallel, stop documents at their deadline, and keep the event loop free. |
| Batch on a server that has a pool | `pool.exportMany` | The batch shares the warm workers with other requests. |
| Script or job that converts many files | `exportPdfBatch` | The function starts a pool, converts every document, and closes the pool. |

## Warm and cold conversions

The first conversion in a thread is a cold conversion. It compiles the converter, starts the text shaper, reads the font index, and loads the default fonts. Later conversions in the same thread are warm: they reuse the compiled code, the shaper, and the fonts.

As a guide, on a laptop a cold conversion of a one-page document takes about 300 ms, which includes the time to load the package. A warm conversion of the same document takes about 40 ms. A worker thread of a pool is ready about 300 ms after the pool starts.

To keep conversions warm:

- Create the pool, or call `warmUpPdfExport`, when the process starts, not in the request handler.
- Keep one pool for the life of the process. Do not create a pool for each request.
- Pass the same font options to the warm-up and to your conversions, so the warm-up loads the fonts that your documents use.
- On a serverless platform, keep instances alive between requests if the platform has that setting.

## Convert on a serverless function

Call `warmUpPdfExport` at module scope. The platform loads the module when it starts an instance, so the one-time work runs before the first request needs it. The function never rejects. It warms each thread one time: later calls return the first call's promise and ignore their own options, so the options of the first call apply.

```ts
// app/api/convert/route.ts
import { exportPdf, warmUpPdfExport } from '@docx-editor.dev/docx-to-pdf';

export const runtime = 'nodejs';

const fonts = { useSystemFonts: false } as const;
const warm = warmUpPdfExport(fonts);

export async function POST(request: Request): Promise<Response> {
  await warm;
  const source = new Uint8Array(await request.arrayBuffer());
  const result = await exportPdf(source, { ...fonts, signal: request.signal, timeoutMs: 30_000 });
  return new Response(new Uint8Array(result.bytes), {
    headers: { 'Content-Type': 'application/pdf' },
  });
}
```

Use a pool with `workers: 0` where worker threads or the separate worker file are not available, such as a function bundled into one file. The pool then converts in the calling thread, one document at a time, and starts no worker thread. With `warmUp: true`, the default, the pool warms the calling thread when you create it, and `pool.ready()` waits for that warm-up:

```ts
import { createPdfExportPool } from '@docx-editor.dev/docx-to-pdf';

const pool = createPdfExportPool({ workers: 0, defaults: { useSystemFonts: false } });
await pool.ready();
```

With `workers: 0`, cancellation and `timeoutMs` are cooperative, as with `exportPdf`: the converter stops at its next check, so a long step completes first.

Give the function enough memory for your largest document. A 300-page document can need more than 1 GiB. See [Limit memory](#limit-memory).

### Deployment notes

- **Next.js:** Keep the converter packages out of the bundle with `serverExternalPackages`, as shown in [Deploy with Next.js](integrations.md#nextjs). A worker pool also needs the package unbundled, so that its worker file is present beside the package code. If the worker file is missing, the pool fails with a `layoutFailed` error that says the worker did not start.
- **AWS Lambda:** The memory size also sets the share of processor time. An instance serves one request at a time, so use `exportPdf` and `warmUpPdfExport` at module scope, not a worker pool.
- **Containers:** The default number of workers comes from the processors that Node.js reports, which can be more than the container's CPU limit. Set `workers` to the CPU limit of the container.
- **Bun:** The pool runs on Bun, but Bun ignores `resourceLimits`. Node.js applies them.

## Convert on a long-running server

Create one pool when the server starts. Each worker thread converts one document at a time and keeps its own fonts and heap. The following server accepts raw DOCX bytes and maps pool errors to HTTP status codes:

```ts
// server.ts
import { createServer } from 'node:http';
import {
  createPdfExportPool,
  ExportResourceError,
  PdfDocumentOpenError,
  PdfFidelityError,
  PdfOutputLimitError,
  PdfPageLimitError,
  PdfPoolError,
  PdfPoolQueueFullError,
  PdfWorkLimitError,
} from '@docx-editor.dev/docx-to-pdf';

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

const pool = createPdfExportPool({
  workers: 4,
  maxQueue: 100,
  maxQueueWaitMs: 10_000,
  defaults: { useSystemFonts: false, timeoutMs: 30_000, maxPages: 500 },
});
// Rejects when the options module fails. Such a pool does not recover.
await pool.ready();

const poolStatus: Record<PdfPoolError['reason'], number> = {
  queueWaitTimeout: 504,
  conversionTimeout: 504,
  workerOutOfMemory: 422,
  workerStopped: 500,
  workerStartFailed: 500,
  poolClosed: 503,
  batchStopped: 503,
};

function statusOf(error: unknown): number {
  if (error instanceof PdfPoolQueueFullError) return 503;
  if (error instanceof PdfDocumentOpenError || error instanceof PdfFidelityError) return 422;
  if (
    error instanceof PdfPageLimitError ||
    error instanceof PdfOutputLimitError ||
    error instanceof PdfWorkLimitError
  )
    return 413;
  if (error instanceof ExportResourceError) {
    if (error.cause instanceof PdfPoolError) return poolStatus[error.cause.reason];
    if (error.code === 'timedOut') return 504;
    // The request deadline ended (504), or the client disconnected (503).
    if (error.code === 'aborted')
      return (error.cause as { name?: string } | undefined)?.name === 'TimeoutError' ? 504 : 503;
  }
  return 500;
}

const server = createServer(async (request, response) => {
  // Cancel the conversion when the client disconnects.
  const disconnected = new AbortController();
  response.on('close', () => disconnected.abort());
  // Limit the time in the queue and in conversion for each request.
  const signal = AbortSignal.any([disconnected.signal, AbortSignal.timeout(35_000)]);
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > MAX_UPLOAD_BYTES) {
        response.writeHead(413).end();
        return;
      }
      chunks.push(chunk);
    }
    const result = await pool.exportPdf(Buffer.concat(chunks), { signal });
    response.writeHead(200, { 'Content-Type': 'application/pdf' }).end(result.bytes);
  } catch (error) {
    const status = statusOf(error);
    if (status === 500) console.error(error);
    response.writeHead(status, status === 503 ? { 'Retry-After': '5' } : {}).end();
  }
});
server.listen(3000);

process.once('SIGTERM', () => {
  // Stop accepting connections. Node.js closes idle connections and waits for open requests.
  server.close(async () => {
    await pool.close();
    process.exit(0);
  });
  // After a grace period, stop the conversions that still run.
  setTimeout(() => void pool.close({ force: true }), 20_000).unref();
});
```

`pool.exportPdf` gives the same result and the same error classes as `exportPdf`. The differences are:

- **Cancellation is immediate.** When the `signal` aborts, a document that waits leaves the queue. A document in conversion stops: the pool stops its worker thread and starts another.
- **The timeout is a hard limit.** A document that runs past `timeoutMs` cannot block its worker. See [Set deadlines](#set-deadlines).
- **A failure stays in its worker.** A document that exhausts the worker's heap or stops its worker fails with an `ExportResourceError`. The pool starts another worker at once. The process and the other documents continue.
- **The pool owns a copy of the bytes.** The pool copies the document bytes one time when you call `exportPdf`. You keep your buffer and can reuse or change it after the call.

### The life of a document in the pool

```mermaid
flowchart TD
  request["pool.exportPdf()"] -->|"pool closed"| disposed["ExportResourceError: disposed"]
  request -->|"more than maxQueue documents wait"| full["PdfPoolQueueFullError"]
  request --> queue["Queue"]
  queue -->|"waits longer than maxQueueWaitMs"| waited["ExportResourceError: timedOut"]
  queue -->|"signal aborts or close"| aborted["ExportResourceError: aborted"]
  queue -->|"a worker is free"| worker["Worker converts the document"]
  worker -->|"runs longer than timeoutMs"| timedOut["ExportResourceError: timedOut"]
  worker -->|"signal aborts or forced close"| stopped["ExportResourceError: aborted"]
  worker -->|"worker runs out of memory or stops"| lost["ExportResourceError: layoutFailed"]
  worker -->|"conversion fails"| failed["Conversion error, as from exportPdf"]
  worker -->|"conversion completes"| result["PdfExportResult"]
```

### Pool options

| Option | Default | Range and use |
| --- | --- | --- |
| `workers` | Available processors minus one, at least 1 and at most 4 | An integer from 0 to 64. The number of worker threads. `0` converts in the calling thread. |
| `maxQueue` | `1024` | An integer from 0 to 1000000. The number of documents that can wait beyond the free worker slots. A document past the limit is refused with `PdfPoolQueueFullError`. With `0`, the pool accepts a document only when a worker slot is free. |
| `maxQueueWaitMs` | Unlimited | An integer from 1 to 2147483647. The longest time in milliseconds that a document can wait for a worker. A document that waits longer rejects with a `timedOut` `ExportResourceError`. |
| `warmUp` | `true` | Start every worker and convert one empty document in each when the pool starts. With `false`, the pool starts a worker when a document needs one, and `pool.ready()` resolves at once without a check of the options module, unless the pool waits to start a worker again after a failure. |
| `defaults` | None | Export options for every document. See [Set export options for a pool](#set-export-options-for-a-pool). |
| `optionsModule` | None | A file URL or an absolute path of a module that gives the options that cannot cross threads. A relative path throws a `TypeError`. |
| `maxJobsPerWorker` | Unlimited | An integer from 1 to `Number.MAX_SAFE_INTEGER`. Replace a worker after it converts this many documents. |
| `maxWorkerHeapBytes` | Unlimited | An integer from 1 to `Number.MAX_SAFE_INTEGER`. Replace a worker when its heap and buffers hold more than this many bytes after a document. The input and output bytes of that document do not count. |
| `resourceLimits` | Node.js defaults | `maxOldGenerationSizeMb`, an integer from 64 to 1048576, and `maxYoungGenerationSizeMb`, an integer from 1 to 1048576, for each worker thread. A smaller heap can stop the whole process while a worker starts, so the pool refuses it with a `RangeError`. Another field name throws a `TypeError`. Node.js applies the limits; Bun ignores them. |

A free worker slot is a slot without a document in conversion, also when its worker still starts. An unknown name or an invalid value throws a `TypeError` or a `RangeError` when you create the pool. When the unknown name is an export option, such as `timeoutMs`, the message tells you to put it in `defaults`.

### Set export options for a pool

The pool merges export options in this order of priority:

1. The options that you pass to `pool.exportPdf` or `pool.exportMany`.
2. The pool's `defaults`.
3. The options that the options module gives.

The warm-up of each worker uses the options module's options with `defaults` over them, the same options as a document without options of its own.

The pool sends `defaults` and the options of each document to its workers as plain data. Font sources, callbacks, and converters cannot cross threads, so these options go in the options module only: `fonts`, `fallbackFonts`, `lastResortFonts`, `glyphFallbacks`, `onFontResolution`, `imageDecodePort`, and `convertPreservedImage`. `signal` goes in the options of one document only. An unknown name, or a name that cannot cross threads, is refused with a `TypeError`. In `defaults`, `createPdfExportPool` throws it. In the options of a document, `pool.exportPdf` does not throw: its returned promise rejects with the `TypeError`, or with a `RangeError` for a number outside its range.

For automatic hyphenation, call `installHyphenation()` from `@docx-editor.dev/pro/hyphenation` in the options module. Each worker needs its own patterns. For text without a language, set `defaults: { defaultLanguage: 'de-DE' }` when you create the pool. Override it for one document with `pool.exportPdf(bytes, { defaultLanguage: 'da-DK' })`.

Use a language tag such as `de-DE`. Omit `defaultLanguage` or pass `undefined` to use the pool default. For `null` or an invalid tag, `createPdfExportPool` throws a `TypeError` and `pool.exportPdf` rejects with a `TypeError`. A language tag alone does not install patterns. Without the module, the worker skips automatic hyphenation without a diagnostic.

Each worker imports the options module one time. The default export is an options object, or a function that returns one. The function can be asynchronous. The following module reads a font file that is beside the module:

```js
// pdf-options.mjs
import { readFile } from 'node:fs/promises';
import { createFontSource } from '@docx-editor.dev/docx-to-pdf';

export default async () => {
  const bytes = await readFile(new URL('./ApplicationSans.ttf', import.meta.url));
  const admitted = createFontSource(new Uint8Array(bytes), {
    family: 'Application Sans',
    weight: 400,
    style: 'normal',
  });
  if ('failure' in admitted) throw new Error(admitted.failure.reason);
  return { useSystemFonts: false, fonts: { sources: [admitted.source] } };
};
```

Create the pool with the module's file URL or its absolute path. A relative path throws a `TypeError`, because it would depend on the working directory of the process:

```ts
import { createPdfExportPool } from '@docx-editor.dev/docx-to-pdf';

const pool = createPdfExportPool({
  optionsModule: new URL('./pdf-options.mjs', import.meta.url),
});
await pool.ready();
```

If the module fails to load or its export is not valid, the pool fails for good. `pool.ready()`, each document that waits, and each later document reject with the module's own error. Fix the module and create another pool.

With `warmUp: false`, no worker loads the module before the first document, so `pool.ready()` resolves at once and does not find a broken module. On a server, keep `warmUp: true`, or convert one document at startup.

### Choose the number of workers

Set `workers` from the processors and the memory of the machine:

- Each worker uses one processor during a conversion. Leave one processor for the server's own requests.
- Each worker holds its own heap. Multiply the peak memory of your largest document by the number of workers.
- More workers than processors do not add throughput.
- In a container, set `workers` to the container's CPU limit.

Each warm worker uses about 170 MiB before it converts a document. As a guide, a 500-page document needs a heap limit of about 512 MiB, so set `resourceLimits.maxOldGenerationSizeMb` from your largest supported document.

Picture data is outside the JavaScript heap, so `resourceLimits` does not limit it. One large picture can use up to about 1 GiB in its worker for a short time. For untrusted input, size the memory of the container as `workers` × (heap limit + about 1 GiB). Or lower `maxPages` and refuse large uploads.

On a 14-core test machine, four workers converted about three times as many documents each second as one worker.

Page compression runs on the Node.js thread pool, which all workers share. The default size is four threads. When you use more than four workers, set the `UV_THREADPOOL_SIZE` environment variable to the number of workers before Node.js starts.

### Limit memory during a sequential batch

Reuse one worker when you convert many documents and need only one result at a time. Read the next document after you write the previous PDF. This keeps queued inputs and completed PDFs out of memory.

```ts
import { readFile, writeFile } from 'node:fs/promises';
import { createPdfExportPool } from '@docx-editor.dev/docx-to-pdf';

async function convertFiles(files: Iterable<{ input: string; output: string }>) {
  const pool = createPdfExportPool({
    workers: 1,
    warmUp: false,
    resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 16 },
  });
  try {
    for (const { input, output } of files) {
      const result = await pool.exportPdf(await readFile(input));
      await writeFile(output, result.bytes, { flag: 'wx' });
    }
  } finally {
    await pool.close();
  }
}
```

Test these example heap limits with your largest documents. A worker can exceed the heap limit and fail a conversion. Measure peak process memory across the full batch, including images and font buffers. If memory grows across conversions, use `maxJobsPerWorker` to replace the worker periodically. Each replacement loads the converter and fonts again.

### Set deadlines

- **Conversion:** `timeoutMs` counts from the moment a worker starts the document, not from your call. The default is 60000 ms. The worker checks the deadline between steps. When one step runs longer, the pool stops the worker up to 500 ms after the deadline and starts another. The document rejects with a `timedOut` `ExportResourceError`.
- **Queue:** `maxQueueWaitMs` limits the wait for a worker. A document that waits longer rejects with a `timedOut` `ExportResourceError` whose message names `maxQueueWaitMs`. Without it, a document can wait without a limit.
- **Request:** To limit the total time of a request, pass a signal that combines the request's signal and a deadline:

  ```ts
  const result = await pool.exportPdf(source, {
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(25_000)]),
  });
  ```

  When the deadline ends the document, it rejects with an `aborted` `ExportResourceError` whose `cause.name` is `'TimeoutError'`. Such a document does not count in `timedOut`.

With `maxQueueWaitMs` and `timeoutMs`, the longest time of one document is `maxQueueWaitMs + timeoutMs + 500` ms. With `workers: 0`, cancellation and `timeoutMs` are cooperative, as with `exportPdf`.

### Handle pool errors

Errors from a worker keep their class, `code`, and `cause`, so `instanceof` checks work as with `exportPdf`. The conversion errors of `exportPdf`, such as `PdfDocumentOpenError`, are in [PDF export API errors](api.md#errors).

Each `ExportResourceError` that the pool makes itself has a `cause` of the class `PdfPoolError`. Its `reason` tells the failures apart, so you do not need to read the message. A cancellation through your `signal` keeps the signal's reason as its `cause` instead. The pool adds these errors:

| Situation | Error and `code` | `error.cause.reason` | What to do |
| --- | --- | --- | --- |
| More than `maxQueue` documents wait | `PdfPoolQueueFullError`, `poolQueueFull` | None | Answer 503 with a `Retry-After` header. Add workers or instances, or raise `maxQueue` if memory allows. |
| The document waited longer than `maxQueueWaitMs` | `ExportResourceError`, `timedOut` | `queueWaitTimeout` | Answer 504. The pool is overloaded. |
| The conversion ran longer than `timeoutMs` | `ExportResourceError`, `timedOut` | `conversionTimeout` | Answer 504. A retry with the same limit fails the same way. |
| A request deadline from `AbortSignal.timeout` ended the document | `ExportResourceError`, `aborted` | None. `cause.name` is `TimeoutError`. | Answer 504. It does not count in `stats().timedOut`. |
| The signal aborted, for example when the client disconnected | `ExportResourceError`, `aborted` | None. `cause` is the signal's reason. | Answer 503, as the server example does. Log it: the client is often gone. |
| `close()` refused a document that waited, or `close({ force: true })` stopped it | `ExportResourceError`, `aborted` | `poolClosed` | Answer 503 with a `Retry-After` header. |
| A call after `close()` | `ExportResourceError`, `disposed` | `poolClosed` | Answer 503 with a `Retry-After` header. |
| A batch stopped before the document started | `ExportResourceError`, `aborted` | `batchStopped` | No action. The batch does not give this item to your loop. |
| The worker ran out of memory during the document | `ExportResourceError`, `layoutFailed` | `workerOutOfMemory` | Answer 422. The document needs more memory than `resourceLimits` allows, so a retry fails the same way. |
| The worker stopped during the document for another reason | `ExportResourceError`, `layoutFailed` | `workerStopped` | Answer 500. The pool replaces the worker at once, so one retry can succeed. |
| No worker could start, for example when the worker file is missing | `ExportResourceError`, `layoutFailed` | `workerStartFailed` | Answer 500. The pool fails for good. Fix the deployment, or use `workers: 0`. When the worker ran out of memory while it started, the message names `resourceLimits`. |
| The options module failed | The module's own error | None | Answer 500. Fix the module and create another pool. |
| An option is unknown, cannot cross threads, or has an invalid value | `TypeError` or `RangeError` | None | Fix the code. `createPdfExportPool` throws it. `pool.exportPdf` and `pool.close` reject with it, and a batch throws it before it reads a source. |

A `PdfPoolError` keeps the original error, such as the worker's out-of-memory error, as its own `cause`. A strict font refusal and the converter's own errors also use `layoutFailed` and `timedOut`, without a `PdfPoolError` cause. The following function maps each reason to an HTTP status code, as the server example does:

```ts
import { ExportResourceError, PdfPoolError } from '@docx-editor.dev/docx-to-pdf';

const poolStatus: Record<PdfPoolError['reason'], number> = {
  queueWaitTimeout: 504,
  conversionTimeout: 504,
  workerOutOfMemory: 422,
  workerStopped: 500,
  workerStartFailed: 500,
  poolClosed: 503,
  batchStopped: 503,
};

function poolStatusOf(error: unknown): number | undefined {
  if (error instanceof ExportResourceError && error.cause instanceof PdfPoolError)
    return poolStatus[error.cause.reason];
  return undefined;
}
```

### Shut down the pool

`pool.close()` refuses the documents that wait with an `aborted` error and waits for the documents in conversion. Later calls to `exportPdf` reject with a `disposed` error. Idle workers do not keep the process alive.

On a server, close the HTTP server first and the pool after it, as the server example shows. If you close the pool first, it refuses the documents of requests that are still open. `pool.close({ force: true })` stops the workers at once, and the documents in conversion reject with an `aborted` error. Use it after a grace period that ends before your platform stops the process.

### Monitor the pool

`pool.stats()` returns a point-in-time count of the pool's workers and documents. The counts from `completed` on only grow.

| Field | Meaning |
| --- | --- |
| `state` | `running`, `closing` after `close()` while documents in conversion complete, `closed` after `close()` completes, or `failed` when the pool failed for good. After `close()`, it is `closing` or `closed`, also when the pool failed before. |
| `workers` | Worker threads that the pool started and did not ask to stop, also those that still start. A thread leaves this count when the pool asks it to stop, before the thread exits. `0` after `close()`, and always `0` with `workers: 0`. |
| `active` | Documents in conversion. |
| `queued` | Documents the pool accepted that are not in conversion yet, also those that wait for a worker to start. At most `maxQueue` plus the free worker slots. |
| `completed` | Documents that completed with a PDF. |
| `failed` | Accepted documents that completed with an error, for any reason: a conversion error, a timeout, a cancellation in the queue or in conversion, a pool failure, or `close()`. |
| `rejected` | Documents refused with `PdfPoolQueueFullError`. They never entered the queue and do not count in `failed`. |
| `timedOut` | Documents in `failed` that rejected with a `timedOut` `ExportResourceError`: after `timeoutMs` in conversion or after `maxQueueWaitMs` in the queue. |
| `replacedWorkers` | Workers the pool replaced after a limit, a cancellation, a timeout, or a failure. Workers that `close()` stops do not count. |

Export `workers`, `active`, and `queued` as gauges, and the counts from `completed` on as counters. Alert when `state` is `failed`: such a pool refuses every document and does not recover. In a healthy pool:

- `state` is `running`.
- `workers` equals the configured number of workers.
- `queued` goes back to `0` between bursts of traffic.
- `rejected` and `timedOut` stay flat.
- `replacedWorkers` grows only as fast as `maxJobsPerWorker`, `maxWorkerHeapBytes`, and cancellations replace workers.

Add workers or instances when `queued` stays near `maxQueue` or `rejected` grows. Call `await pool.ready()` at startup: it rejects when the options module fails or no worker can start, and such a pool does not recover. The process stays alive while `pool.ready()` waits. Create another pool after you fix the cause.

When a worker stops during a document, for example out of memory, only that document fails, and the pool starts another worker at once. When a worker stops while it is idle or does not start, the pool starts another after a delay. The delay starts at 100 ms and doubles up to 5 s. It resets when a worker completes a document or runs for 5 s. Before any worker has started, 4 failed starts in a row fail the pool for good. A worker that the pool stops after a timeout, a cancellation, or a limit is replaced at once.

## Convert a batch

`exportPdfBatch` converts many documents with a temporary pool. It starts a pool, converts every document, and closes the pool, also when your loop stops early. It uses `warmUp: false` unless you set it, so a worker starts when a document needs it.

```ts
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { exportPdfBatch } from '@docx-editor.dev/docx-to-pdf';

const names = (await readdir('in')).filter((name) => name.endsWith('.docx'));
await mkdir('out', { recursive: true });

async function* sources() {
  for (const name of names) yield await readFile(`in/${name}`);
}

for await (const item of exportPdfBatch(sources(), { workers: 4, ordered: false })) {
  const name = names[item.index];
  if (item.ok) await writeFile(`out/${name.replace(/\.docx$/, '.pdf')}`, item.result.bytes);
  else console.error(name, item.error);
}
```

The second argument differs between the two batch functions:

- `exportPdfBatch(sources, options)` takes the pool options, such as `workers` and `defaults`, and `ordered`.
- `pool.exportMany(sources, options)` takes the export options of each document, such as `timeoutMs` and `signal`, and `ordered`.

Both functions behave the same way:

- **Back-pressure:** The batch reads the next source only when the pool can accept it, also when other callers use the same pool. It never gives an item with `PdfPoolQueueFullError`. It reads at most two documents for each worker ahead of your loop, so pass a generator, as in the example, to keep a large batch out of memory.
- **Order:** The default order is input order. One slow document then delays the items after it and can leave workers idle. Use `ordered: false` for throughput: each item then comes when its document completes. Each item has its input `index` in both orders.
- **Failures:** A document that fails gives an item with `ok: false` and its error, and the batch continues.
- **Early stop:** When your loop stops early, for example with `break`, the batch cancels its documents that wait. With `pool.exportMany`, documents in conversion complete and their results are dropped. `exportPdfBatch` force-closes its temporary pool, which stops them at once.
- **Async sources:** The batch can return completed PDFs while it waits for the next document. When the batch stops during a read, it calls `return()` without waiting for the read. Pass the same abort signal to your source to cancel pending reads.
- **Source errors:** When the sources throw, the batch first gives the items of the documents that it read before, then throws the error.
- **Stop:** The batch stops when no document can be converted any more: after `pool.close()`, after the pool fails for good, or when the batch `signal` aborts. It stops reading the sources and calls their `return()` method. It gives the items of the documents in conversion, then throws a `disposed` error, the pool's failure, or an `aborted` error. A source without an end therefore cannot keep the loop running.
- **Invalid options:** An invalid option in `pool.exportMany` throws before the batch reads a source.
- **Shared queue:** A batch on a shared pool uses the same queue as direct calls to `pool.exportPdf`. A batch keeps up to two documents for each worker in the pool, in conversion or in the queue. With `workers: 0`, it keeps up to two documents. Set `maxQueue` to at least 2 × `workers` for each batch that can run at the same time, plus the room that direct callers need. Otherwise direct callers can get `PdfPoolQueueFullError`.

### Single documents and batches

| Workload | Fastest setup |
| --- | --- |
| One document, then the process exits | `exportPdf`. A pool adds the start time of a worker thread. |
| A few documents in a script | `exportPdfBatch`. Workers start when documents need them. |
| A stream of single documents | One pool with `warmUp: true`. Each request gets a warm worker. |
| Large batches on a server | `pool.exportMany` on the server's pool, with `ordered: false`. |

To convert one document to PDF more than one time, or to PDF and Markdown, open [a reusable session](markdown-contract.md#reuse-one-session). The session parses and lays out the document one time.

## Limit memory

The converter holds the parsed document, its layout, and the PDF in memory. Peak memory grows with the page count and with large pictures.

- Set `maxPages` and `maxOutputBytes` to refuse documents that are larger than your service supports.
- Set `resourceLimits.maxOldGenerationSizeMb` so that one document cannot use the memory of the whole machine.
- Set `maxWorkerHeapBytes` to replace a worker after a large document. A replaced worker returns its memory to the operating system.
- Set `maxJobsPerWorker` if you want workers to restart on a schedule.

On Linux with glibc, many threads can keep freed memory in separate allocator arenas. If the resident memory of the process stays high after large documents, set the `MALLOC_ARENA_MAX=2` environment variable.

## What makes a document slow

Conversion time grows with the page count. These document features add time:

- **Footnotes on many pages.** The layout places the text again when a footnote changes the room on a page.
- **Tables with rows that span many pages.** A row that splits across pages is placed for each page it reaches.
- **Large PNG pictures with transparency.** The converter splits each picture into color data and transparency data. JPEG pictures and PNG pictures without transparency keep their compressed data.
- **Fonts that are not installed.** The converter looks for a substitute for each missing family. Provide the fonts that your documents use. See [Configure PDF fonts](fonts.md).

Use `timeoutMs` to set the longest time that one document can take.
