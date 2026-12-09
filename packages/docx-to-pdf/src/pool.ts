/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A pool of worker threads that convert documents in parallel, and batch helpers on top of it.
import { availableParallelism } from 'node:os';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { ExportResourceError } from '@docx-editor.dev/core/export';
import { timeLimitMessage } from './context.ts';
import { exportPdf } from './export-pdf.ts';
import { runBatch } from './pool-batch.ts';
import {
  checkPoolOptionNames,
  closeForce,
  integerOption,
  jobOptions,
  optionsModuleUrl,
  poolDefaults,
  PdfPoolError,
  PdfPoolQueueFullError,
  workerResourceLimits,
  type PdfPoolErrorReason,
  type PdfBatchItem,
  type PdfExportBatchOptions,
  type PdfExportPool,
  type PdfExportPoolOptions,
  type PdfExportPoolState,
  type PdfPoolExportOptions,
} from './pool-options.ts';
import {
  decodeErrorSafely,
  isWorkerMessage,
  messageOf,
  ownedCopy,
  toError,
  type ToWorker,
  type WireJobOptions,
  type WorkerStart,
} from './pool-protocol.ts';
import { loadPoolOptionsModule, warmUpPdfExport } from './pool-setup.ts';
import type { PdfExportOptions, PdfExportResult } from './types.ts';

/** How long past its own deadline a document can run before the pool stops its worker. */
const HARD_TIMEOUT_GRACE_MS = 500;
/** The first delay before the pool starts a worker again after a worker failed. */
const RESTART_DELAY_MS = 100;
/** The longest delay before a restart. A worker that runs this long counts as healthy. */
const MAX_RESTART_DELAY_MS = 5000;
/** Before any worker started, this many failed starts in a row fail the pool for good. */
const MAX_FIRST_START_FAILURES = 4;
/** The longest timer delay. Node.js runs a longer delay after 1 ms. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

/** A timer delay that Node.js does not shorten to 1 ms. */
export function timerDelay(ms: number): number {
  return Math.min(ms, MAX_TIMER_DELAY_MS);
}

const EMPTY = new Uint8Array(0);

declare const __filename: string;

/**
 * The worker script beside this module. The source runs `pool-worker.ts`. Both builds run the
 * ES module `pool-worker.js`: a worker thread loads an ES module whatever the parent's format is,
 * so the package ships the conversion code once and not a second time for CommonJS.
 */
function workerScript(): URL {
  // The source and the ESM build have `import.meta.url`. The CommonJS build has an empty
  // `import.meta`, and its own module-scoped `__filename`. A global `__filename` in an ES module
  // process, such as one from `node -e`, is never read.
  const meta: unknown = import.meta.url;
  const here = typeof meta === 'string' && meta !== '' ? meta : pathToFileURL(__filename).href;
  return new URL(here.endsWith('.ts') ? './pool-worker.ts' : './pool-worker.js', here);
}

/**
 * The parent's Node.js options for a worker thread, without `--input-type`: a worker refuses
 * it, so `node --input-type=module -e` could not start the pool.
 */
export function workerExecArgv(execArgv: readonly string[] = process.execArgv): string[] {
  const kept: string[] = [];
  for (let at = 0; at < execArgv.length; at += 1) {
    const arg = execArgv[at]!;
    if (arg === '--input-type') at += 1;
    else if (!arg.startsWith('--input-type=')) kept.push(arg);
  }
  return kept;
}

function errorCode(error: unknown): unknown {
  try {
    return (error as { code?: unknown } | null)?.code;
  } catch {
    return undefined;
  }
}

/** An error that the pool makes itself: its `cause` is a {@link PdfPoolError} with `reason`. */
function poolError(
  code: ExportResourceError['code'],
  reason: PdfPoolErrorReason,
  message: string,
  cause?: unknown
): ExportResourceError {
  const detail = new PdfPoolError(reason, message, cause === undefined ? undefined : { cause });
  return new ExportResourceError(code, message, { cause: detail });
}

const OUT_OF_MEMORY_HINT =
  'Raise resourceLimits.maxOldGenerationSizeMb of the pool, or leave resourceLimits out.';

/** The error of a document whose worker thread stopped in the middle of it. */
export function workerStoppedError(cause: unknown): ExportResourceError {
  if (errorCode(cause) === 'ERR_WORKER_OUT_OF_MEMORY')
    return poolError(
      'layoutFailed',
      'workerOutOfMemory',
      `The PDF export worker ran out of memory for this document. ${OUT_OF_MEMORY_HINT}`,
      cause
    );
  return poolError(
    'layoutFailed',
    'workerStopped',
    `The PDF export worker stopped: ${messageOf(cause)}`,
    cause
  );
}

/** The error of a pool whose workers do not start. */
export function workerStartError(cause: unknown): ExportResourceError {
  if (errorCode(cause) === 'ERR_WORKER_OUT_OF_MEMORY')
    return poolError(
      'layoutFailed',
      'workerStartFailed',
      `The PDF export worker ran out of memory while it started. ${OUT_OF_MEMORY_HINT}`,
      cause
    );
  return poolError(
    'layoutFailed',
    'workerStartFailed',
    `The PDF export worker did not start: ${messageOf(cause)}. ` +
      'Use workers: 0 where worker threads or the worker file are not available.',
    cause
  );
}

function abortedError(signal: AbortSignal | undefined): ExportResourceError {
  return new ExportResourceError('aborted', 'PDF conversion aborted', { cause: signal?.reason });
}

function disposedError(): ExportResourceError {
  return poolError('disposed', 'poolClosed', 'The PDF export pool is closed');
}

/** Gives the converter's own `timeoutMs` error the same cause as the pool's hard deadline. */
function markConversionTimeout(error: unknown, timeoutMs: number): unknown {
  if (
    error instanceof ExportResourceError &&
    error.code === 'timedOut' &&
    error.cause === undefined &&
    error.message === timeLimitMessage(timeoutMs)
  )
    Object.defineProperty(error, 'cause', {
      value: new PdfPoolError('conversionTimeout', error.message),
      writable: true,
      configurable: true,
    });
  return error;
}

/** Removes a listener from a signal. A signal-like object that throws cannot break the pool. */
function removeAbortListener(signal: AbortSignal | undefined, listener: () => void): void {
  try {
    signal?.removeEventListener('abort', listener);
  } catch {
    // The signal passed the checks of `exportPdf`; a throwing method is the caller's problem.
  }
}

interface Job {
  readonly id: number;
  /** The pool's own copy of the bytes, until a worker takes it. */
  source: Uint8Array;
  readonly wire: WireJobOptions;
  readonly timeoutMs: number;
  readonly signal: AbortSignal | undefined;
  /** The batch that submitted the document, so the batch can cancel it in the queue. */
  readonly batch: object | undefined;
  readonly resolve: (result: PdfExportResult) => void;
  readonly reject: (error: unknown) => void;
  state: 'queued' | 'running' | 'settled';
  worker?: PoolWorker;
  /** The one abort listener of the job, from `exportPdf` to its settlement. */
  onAbort?: () => void;
  /** The queue wait limit, then the hard deadline of the conversion. */
  timer?: ReturnType<typeof setTimeout>;
  /** Stops a conversion in the calling thread, for `workers: 0`. */
  inlineStop?: AbortController;
}

interface PoolWorker {
  readonly thread: Worker;
  ready: boolean;
  readyAt: number;
  job: Job | undefined;
  jobs: number;
  completed: number;
  /** The pool stopped this thread itself, so its exit is not a failure. */
  retired: boolean;
}

type Listeners = Set<() => void>;

function notify(listeners: Listeners): void {
  for (const listener of [...listeners]) listener();
}

function nextNotice(listeners: Listeners): Promise<void> {
  return new Promise<void>((resolve) => {
    const listener = (): void => {
      listeners.delete(listener);
      resolve();
    };
    listeners.add(listener);
  });
}

/**
 * Start a pool of worker threads for PDF conversion.
 *
 * One conversion uses one processor for most of its time, so a server converts documents in
 * parallel only with several threads or processes. Each worker of the pool stays warm between
 * documents. The pool also stops a document at its deadline or on cancellation, which a
 * conversion in the calling thread cannot do in the middle of layout.
 *
 * A worker that stops during a document fails only that document and is replaced at once. A
 * worker that stops outside a document, or does not start, is replaced after a delay that
 * starts at 100 ms and doubles up to 5 s. The delay resets when a worker completes a document
 * or runs for 5 s. Before any worker started, 4 failed starts in a row fail the pool for good.
 *
 * Each {@link ExportResourceError} that the pool makes itself has a {@link PdfPoolError}
 * `cause` whose `reason` names the failure.
 *
 * Call {@link PdfExportPool.close} when the server stops. Idle workers do not keep the process
 * alive.
 * @public
 */
export function createPdfExportPool(options: PdfExportPoolOptions = {}): PdfExportPool {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw new TypeError('options must be an object');
  checkPoolOptionNames(options, false);
  const size =
    integerOption(options.workers, 'workers', 0, 64) ??
    Math.max(1, Math.min(4, availableParallelism() - 1));
  const maxQueue = integerOption(options.maxQueue, 'maxQueue', 0, 1_000_000) ?? 1024;
  const maxQueueWaitMs = integerOption(options.maxQueueWaitMs, 'maxQueueWaitMs', 1, 2_147_483_647);
  const maxJobs =
    integerOption(options.maxJobsPerWorker, 'maxJobsPerWorker', 1, Number.MAX_SAFE_INTEGER) ??
    Infinity;
  const maxHeap =
    integerOption(options.maxWorkerHeapBytes, 'maxWorkerHeapBytes', 1, Number.MAX_SAFE_INTEGER) ??
    Infinity;
  const warmUp = options.warmUp ?? true;
  if (typeof warmUp !== 'boolean') throw new TypeError('warmUp must be boolean');
  const optionsModule = optionsModuleUrl(options.optionsModule);
  // Check the defaults now, so a wrong value fails the pool and not every document.
  const defaults = poolDefaults(options.defaults);
  const resourceLimits = workerResourceLimits(options.resourceLimits);
  const slots = Math.max(1, size);

  const queue: Job[] = [];
  const workers = new Set<PoolWorker>();
  const exiting = new Set<Promise<unknown>>();
  const counts = {
    active: 0,
    completed: 0,
    failed: 0,
    rejected: 0,
    timedOut: 0,
    replacedWorkers: 0,
  };
  let nextId = 0;
  let closed = false;
  let closing: Promise<void> | undefined;
  /** `close()` completed and every worker stopped. */
  let closeDone = false;
  /** The pool failed for good: the options module failed, or no worker could start. */
  let failure: Error | undefined;
  let anyStarted = false;
  let firstStartFailures = 0;
  /** Failures in a row of workers that were not healthy; it sets the restart delay. */
  let failureStreak = 0;
  let restartTimer: ReturnType<typeof setTimeout> | undefined;
  const readyListeners: Listeners = new Set();
  const settledListeners: Listeners = new Set();

  const settle = (job: Job, error: unknown, result?: PdfExportResult): void => {
    if (job.state === 'settled') return;
    const running = job.state === 'running';
    job.state = 'settled';
    clearTimeout(job.timer);
    if (job.onAbort) removeAbortListener(job.signal, job.onAbort);
    job.onAbort = undefined;
    job.worker = undefined;
    job.source = EMPTY;
    if (running) counts.active -= 1;
    else {
      const at = queue.indexOf(job);
      if (at >= 0) queue.splice(at, 1);
    }
    if (result) {
      counts.completed += 1;
      job.resolve(result);
    } else {
      counts.failed += 1;
      if (running) markConversionTimeout(error, job.timeoutMs);
      if (error instanceof ExportResourceError && error.code === 'timedOut') counts.timedOut += 1;
      job.reject(error);
    }
    notify(settledListeners);
  };
  const hasCapacity = (): boolean => queue.length - (slots - counts.active) < maxQueue;

  // --- The calling thread, for `workers: 0` -------------------------------------------------
  let inlineBase: Promise<PdfExportOptions> | undefined;
  let inlineJob: Job | undefined;
  const loadInline = (): Promise<PdfExportOptions> =>
    (inlineBase ??= loadPoolOptionsModule(optionsModule).then(
      async (base) => {
        if (warmUp) await warmUpPdfExport({ ...base, ...defaults });
        return base;
      },
      (error: unknown) => {
        fail(toError(error));
        throw error;
      }
    ));
  const runInline = (): void => {
    if (inlineJob || failure) return;
    const job = queue.shift();
    if (!job) return;
    job.state = 'running';
    clearTimeout(job.timer);
    counts.active += 1;
    inlineJob = job;
    const stop = new AbortController();
    job.inlineStop = stop;
    const source = job.source;
    job.source = EMPTY;
    void loadInline()
      .then((base) => exportPdf(source, { ...base, ...job.wire, signal: stop.signal }))
      .then(
        (result) => settle(job, undefined, result),
        (error: unknown) => settle(job, error)
      )
      .finally(() => {
        inlineJob = undefined;
        notify(settledListeners);
        pump();
      });
  };

  // --- Worker threads ------------------------------------------------------------------------
  const retire = (worker: PoolWorker): void => {
    if (worker.retired) return;
    worker.retired = true;
    workers.delete(worker);
    const exit = worker.thread.terminate().catch(() => undefined);
    exiting.add(exit);
    void exit.finally(() => exiting.delete(exit));
  };
  /** Calls of `ready()` that wait. They keep the process alive, as documents that wait do. */
  let readyWaiters = 0;
  const holdRestartTimer = (): void => {
    if (restartTimer === undefined) return;
    if (queue.length > 0 || readyWaiters > 0) restartTimer.ref();
    else restartTimer.unref();
  };
  const scheduleRestart = (delay: number): void => {
    if (restartTimer !== undefined) return;
    restartTimer = setTimeout(() => {
      restartTimer = undefined;
      // `pump` notifies the calls of `ready()`, also when no worker starts.
      pump();
    }, timerDelay(delay));
    holdRestartTimer();
  };
  /** The pool fails for good. Documents in conversion complete; every other one rejects. */
  function fail(error: Error): void {
    if (failure || closed) return;
    failure = error;
    clearTimeout(restartTimer);
    restartTimer = undefined;
    for (const job of queue.splice(0)) settle(job, error);
    pump();
    notify(settledListeners);
  }
  /** A thread that the pool did not stop exited or failed. */
  const lost = (worker: PoolWorker, cause: unknown): void => {
    if (worker.retired) return;
    const job = worker.job;
    worker.job = undefined;
    retire(worker);
    const healthy =
      worker.ready &&
      (worker.completed > 0 || performance.now() - worker.readyAt >= MAX_RESTART_DELAY_MS);
    workerFailed(worker.ready, healthy, job, cause);
  };
  function workerFailed(
    started: boolean,
    healthy: boolean,
    job: Job | undefined,
    cause: unknown
  ): void {
    if (closed || failure) {
      if (job) settle(job, workerStoppedError(cause));
      return pump();
    }
    if (job) {
      // The document stopped its worker, for example out of memory. That is the document's
      // failure, not the pool's: start the next worker at once and keep the failure streak.
      counts.replacedWorkers += 1;
      settle(job, workerStoppedError(cause));
      pump();
      return;
    }
    if (!started && !anyStarted) {
      firstStartFailures += 1;
      // A missing worker file or dependency fails every start the same way.
      const code = errorCode(cause);
      if (
        code === 'MODULE_NOT_FOUND' ||
        code === 'ERR_MODULE_NOT_FOUND' ||
        firstStartFailures >= MAX_FIRST_START_FAILURES
      )
        return fail(workerStartError(cause));
    }
    counts.replacedWorkers += 1;
    failureStreak = healthy ? 0 : failureStreak + 1;
    if (failureStreak > 0)
      scheduleRestart(Math.min(MAX_RESTART_DELAY_MS, RESTART_DELAY_MS * 2 ** (failureStreak - 1)));
    pump();
  }
  /** Stop a worker on purpose, with the error of its document, and start another if needed. */
  const stopWorker = (worker: PoolWorker, error: unknown): void => {
    const job = worker.job;
    worker.job = undefined;
    retire(worker);
    if (!closed) counts.replacedWorkers += 1;
    if (job) settle(job, error);
    pump();
  };
  const startJob = (worker: PoolWorker, job: Job): void => {
    job.state = 'running';
    clearTimeout(job.timer);
    counts.active += 1;
    worker.job = job;
    worker.jobs += 1;
    job.worker = worker;
    worker.thread.ref();
    // The worker's own deadline ends a document between steps. This timer ends one that
    // stays in a single long step.
    job.timer = setTimeout(
      () =>
        stopWorker(
          worker,
          poolError('timedOut', 'conversionTimeout', timeLimitMessage(job.timeoutMs))
        ),
      timerDelay(job.timeoutMs + HARD_TIMEOUT_GRACE_MS)
    );
    const source = job.source;
    job.source = EMPTY;
    const message: ToWorker = { type: 'job', id: job.id, source, options: job.wire };
    try {
      // The pool's copy moves to the worker; the caller's bytes stay where they are.
      worker.thread.postMessage(message, [source.buffer as ArrayBuffer]);
    } catch (error) {
      worker.job = undefined;
      worker.thread.unref();
      settle(job, error);
    }
  };
  function spawn(): void {
    const start: WorkerStart = { optionsModule, warmUp, defaults };
    let thread: Worker;
    try {
      thread = new Worker(workerScript(), {
        workerData: start,
        execArgv: workerExecArgv(),
        ...(resourceLimits ? { resourceLimits } : {}),
      });
    } catch (error) {
      // It counts like a thread that stopped before it was ready.
      return workerFailed(false, false, undefined, error);
    }
    const worker: PoolWorker = {
      thread,
      ready: false,
      readyAt: 0,
      job: undefined,
      jobs: 0,
      completed: 0,
      retired: false,
    };
    workers.add(worker);
    thread.on('message', (message: unknown) => {
      // Code in the options module can post on the same port. Only the pool's messages count.
      if (worker.retired || !isWorkerMessage(message)) return;
      if (message.type === 'ready') {
        worker.ready = true;
        worker.readyAt = performance.now();
        anyStarted = true;
        // An idle worker does not keep the process alive.
        thread.unref();
        pump();
        return;
      }
      if (message.type === 'failed') {
        // The options module failed. A new worker would fail the same way.
        retire(worker);
        return fail(decodeErrorSafely(message.error));
      }
      const job = worker.job;
      if (!job || job.id !== message.id) return;
      worker.job = undefined;
      worker.completed += 1;
      thread.unref();
      if (message.result) settle(job, undefined, message.result);
      else settle(job, decodeErrorSafely(message.error!));
      if (worker.jobs >= maxJobs || message.heapBytes > maxHeap) {
        retire(worker);
        if (!closed) counts.replacedWorkers += 1;
      }
      pump();
    });
    thread.on('error', (error) => lost(worker, error));
    thread.on('exit', (code) => lost(worker, new Error(`exit code ${code}`)));
  }
  /**
   * Give documents to free workers, and start the workers the pool needs. Then wake the calls of
   * `ready()`, so each one checks the state again after every change.
   */
  function pump(): void {
    try {
      fill();
    } finally {
      notify(readyListeners);
    }
  }
  function fill(): void {
    if (size === 0) return runInline();
    if (closed || failure) {
      for (const worker of [...workers]) if (!worker.job) retire(worker);
      return;
    }
    for (const worker of workers) {
      if (queue.length === 0) break;
      if (worker.ready && !worker.job) startJob(worker, queue.shift()!);
    }
    if (restartTimer !== undefined) return;
    const wanted = warmUp ? size : Math.min(size, counts.active + queue.length);
    while (workers.size < wanted && restartTimer === undefined && !failure) {
      const before = workers.size;
      spawn();
      if (workers.size === before) break;
    }
  }

  const submit = (source: Uint8Array, given: PdfPoolExportOptions = {}, batch?: object) =>
    new Promise<PdfExportResult>((resolve, reject) => {
      if (!(source instanceof Uint8Array)) throw new TypeError('source must be a Uint8Array');
      // It checks `signal` as `exportPdf` does.
      const { wire, timeoutMs } = jobOptions(defaults, given);
      const signal = given.signal;
      if (closed) throw disposedError();
      if (failure) throw failure;
      if (signal?.aborted) throw abortedError(signal);
      if (!hasCapacity()) {
        counts.rejected += 1;
        throw new PdfPoolQueueFullError(maxQueue, size);
      }
      const job: Job = {
        id: nextId++,
        source: ownedCopy(source),
        wire,
        timeoutMs,
        signal,
        batch,
        resolve,
        reject,
        state: 'queued',
      };
      if (signal) {
        job.onAbort = () => {
          if (job.state === 'queued') settle(job, abortedError(signal));
          else if (job.worker) stopWorker(job.worker, abortedError(signal));
          // In the calling thread, the converter stops at its next check.
          else job.inlineStop?.abort(signal.reason);
        };
        signal.addEventListener('abort', job.onAbort, { once: true });
      }
      if (maxQueueWaitMs !== undefined)
        job.timer = setTimeout(() => {
          if (job.state !== 'queued') return;
          settle(
            job,
            poolError(
              'timedOut',
              'queueWaitTimeout',
              `The document waited in the PDF export pool queue for more than ${maxQueueWaitMs} ms (maxQueueWaitMs)`
            )
          );
        }, timerDelay(maxQueueWaitMs));
      queue.push(job);
      holdRestartTimer();
      pump();
    });

  if (size === 0) {
    if (warmUp) void loadInline().catch(() => undefined);
  } else if (warmUp) pump();

  const forceStop = (): void => {
    const error = poolError('aborted', 'poolClosed', 'The PDF export pool closed (force)');
    for (const worker of [...workers]) {
      const job = worker.job;
      worker.job = undefined;
      retire(worker);
      if (job) settle(job, error);
    }
    if (inlineJob) {
      // The converter stops at its next check; the document rejects now, as in a worker.
      inlineJob.inlineStop?.abort(error);
      settle(inlineJob, error);
    }
  };

  return {
    exportPdf: (source, given) => submit(source, given),
    exportMany(sources, given) {
      return runBatch(
        {
          readAhead: slots * 2,
          hasCapacity: () => closed || failure !== undefined || hasCapacity(),
          check: (batchOptions) => void jobOptions(defaults, batchOptions),
          stopError(signal) {
            if (closed) return disposedError();
            if (failure) return failure;
            if (signal?.aborted) return abortedError(signal);
            return undefined;
          },
          submit,
          cancelQueued(batch) {
            for (const job of queue.filter((item) => item.batch === batch))
              settle(
                job,
                poolError(
                  'aborted',
                  'batchStopped',
                  'The batch stopped before the document started'
                )
              );
          },
          onSettled(listener) {
            settledListeners.add(listener);
            return () => settledListeners.delete(listener);
          },
        },
        sources,
        given
      );
    },
    async ready() {
      readyWaiters += 1;
      holdRestartTimer();
      try {
        for (;;) {
          if (closed) throw disposedError();
          if (failure) throw failure;
          if (size === 0) {
            if (warmUp) await loadInline().catch(() => undefined);
            if (closed) throw disposedError();
            if (failure) throw failure;
            return;
          }
          if (restartTimer === undefined && [...workers].every((worker) => worker.ready)) return;
          await nextNotice(readyListeners);
        }
      } finally {
        readyWaiters -= 1;
        holdRestartTimer();
      }
    },
    stats() {
      const state: PdfExportPoolState = closed
        ? closeDone
          ? 'closed'
          : 'closing'
        : failure
          ? 'failed'
          : 'running';
      return {
        state,
        workers: workers.size,
        active: counts.active,
        queued: queue.length,
        completed: counts.completed,
        failed: counts.failed,
        rejected: counts.rejected,
        timedOut: counts.timedOut,
        replacedWorkers: counts.replacedWorkers,
      };
    },
    close(closeOptions) {
      let force: boolean;
      try {
        force = closeForce(closeOptions);
      } catch (error) {
        return Promise.reject(error);
      }
      if (!closing) {
        closed = true;
        clearTimeout(restartTimer);
        restartTimer = undefined;
        const refused = poolError(
          'aborted',
          'poolClosed',
          'The PDF export pool closed before the document started'
        );
        for (const job of queue.splice(0)) settle(job, refused);
        pump();
        notify(settledListeners);
        closing = (async () => {
          while (counts.active > 0 || inlineJob) await nextNotice(settledListeners);
          for (const worker of [...workers]) retire(worker);
          await Promise.all([...exiting]);
          closeDone = true;
        })();
      }
      if (force) forceStop();
      return closing;
    },
  };
}

/**
 * Convert a batch of documents with a temporary pool. The results come in input order, or as
 * they complete with `ordered: false`.
 *
 * The function starts a pool, converts every document, and closes the pool. When the consumer
 * stops early, it stops the workers at once and drops the documents in conversion. For a
 * server that converts documents all the time, keep one pool from {@link createPdfExportPool}
 * instead: its workers stay warm between batches.
 * @public
 */
export async function* exportPdfBatch(
  sources: Iterable<Uint8Array> | AsyncIterable<Uint8Array>,
  options: PdfExportBatchOptions = {}
): AsyncGenerator<PdfBatchItem, void, undefined> {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw new TypeError('options must be an object');
  checkPoolOptionNames(options, true);
  const { ordered, ...poolOptions } = options;
  if (ordered !== undefined && typeof ordered !== 'boolean')
    throw new TypeError('ordered must be boolean');
  // A short batch does not need every worker, so each one starts when a document needs it.
  const pool = createPdfExportPool({ ...poolOptions, warmUp: poolOptions.warmUp ?? false });
  let finished = false;
  try {
    yield* pool.exportMany(sources, ordered === undefined ? {} : { ordered });
    finished = true;
  } finally {
    await pool.close({ force: !finished });
  }
}
