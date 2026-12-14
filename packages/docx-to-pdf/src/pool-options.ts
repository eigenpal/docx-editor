/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The public types of the PDF export pool, and the checks of its options.
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { validateOptions } from './options.ts';
import {
  POOL_JOB_OPTION_NAMES,
  POOL_MODULE_OPTION_NAMES,
  POOL_REFUSED_OPTION_NAMES,
  type WireJobOptions,
} from './pool-protocol.ts';
import type { PdfExportOptions, PdfExportResult } from './types.ts';

/**
 * The export options a pool accepts for each document. Each one is plain data, so it can go to
 * a worker thread. Options that hold functions, such as font sources, go in
 * {@link PdfExportPoolOptions.optionsModule}.
 * @public
 */
export type PdfPoolExportOptions = Pick<
  PdfExportOptions,
  | 'fidelityPolicy'
  | 'fontPolicy'
  | 'comments'
  | 'timeoutMs'
  | 'maxOutputBytes'
  | 'maxPages'
  | 'useSystemFonts'
  | 'displayMode'
  | 'defaultLanguage'
  | 'documentLigatures'
  | 'fontShaping'
  | 'revisionMarkup'
  | 'revisionAuthorSlots'
  | 'fieldDate'
  | 'resourceTimeoutMs'
  | 'fontResolutionTimeoutMs'
> & {
  /**
   * Cancels this document. A document that waits leaves the queue, and a document in a worker
   * thread stops immediately: the pool stops that thread and starts a new one. Both reject with
   * an `aborted` {@link ExportResourceError} whose `cause` is the signal's reason. With
   * `workers: 0`, a document in conversion stops at the next check of the converter and rejects
   * as `exportPdf` does.
   *
   * A deadline from `AbortSignal.timeout` also rejects with `aborted`, with a `cause` named
   * `TimeoutError`. It does not count in {@link PdfExportPoolStats.timedOut}.
   *
   * In {@link PdfExportPool.exportMany}, the signal cancels every document of the batch, and an
   * abort stops the batch.
   */
  readonly signal?: AbortSignal;
};

/**
 * Options of a batch: the export options of each document, and the order of the results.
 * @public
 */
export interface PdfPoolBatchOptions extends PdfPoolExportOptions {
  /**
   * Give the results in input order. Defaults to true. With false, the batch gives each result
   * when its document completes. Each item has its input `index` in both orders.
   */
  readonly ordered?: boolean;
}

/**
 * Configuration of a PDF export pool. An unknown option name throws a `TypeError`, and a value
 * out of its range throws a `RangeError`, when you create the pool.
 * @public
 */
export interface PdfExportPoolOptions {
  /**
   * The number of worker threads, an integer from 0 to 64. Each thread converts one document at a time and
   * holds its own fonts and heap. The default is the number of available processors minus one,
   * at least 1 and at most 4.
   *
   * With 0, the pool converts in the calling thread, one document at a time. Use 0 where worker
   * threads or the separate worker file are not available, such as a function bundled into one
   * file. With 0, cancellation and `timeoutMs` stop a document only at the next check of the
   * converter, as with `exportPdf`.
   */
  readonly workers?: number;
  /**
   * The number of documents that can wait beyond the free worker slots. A free slot is a worker
   * slot without a document in conversion, also when its worker still starts. A document that
   * would wait beyond this limit is refused with {@link PdfPoolQueueFullError}. With 0, the pool
   * accepts a document only when a slot is free. An integer from 0 to 1000000. The default is
   * 1024.
   */
  readonly maxQueue?: number;
  /**
   * The longest time in milliseconds that a document can wait for a worker. A document that
   * waits longer rejects with a `timedOut` {@link ExportResourceError}. An integer from 1 to
   * 2147483647. Unlimited by default. `timeoutMs` does not include this wait.
   */
  readonly maxQueueWaitMs?: number;
  /**
   * Start every worker and convert one empty document in each when the pool starts. The first
   * document of each worker then starts warm. Defaults to true. With false, the pool starts a
   * worker when a document needs one. With `workers: 0` and true, the pool warms the calling
   * thread when it starts, and {@link PdfExportPool.ready} waits for it.
   *
   * The warm-up uses the options module's options with `defaults` over them, the same options
   * as a document without options of its own.
   *
   * With false, {@link PdfExportPool.ready} resolves at once and does not load the options
   * module, so it does not find a broken module. On a server, keep true, or convert one
   * document at startup.
   */
  readonly warmUp?: boolean;
  /**
   * Replace a worker after it converts this many documents. An integer from 1 to
   * `Number.MAX_SAFE_INTEGER`. Unlimited by default.
   */
  readonly maxJobsPerWorker?: number;
  /**
   * Replace a worker when its JavaScript heap and buffers hold more than this many bytes after
   * a document. The input and output bytes of that document do not count. A large document can
   * leave a worker with a large heap. An integer from 1 to `Number.MAX_SAFE_INTEGER`. Unlimited
   * by default.
   */
  readonly maxWorkerHeapBytes?: number;
  /**
   * V8 heap limits for each worker thread, in megabytes. A document that needs more heap
   * rejects with a `layoutFailed` {@link ExportResourceError} whose `cause` is a
   * {@link PdfPoolError} with the reason `workerOutOfMemory`, and the pool replaces the worker.
   * The process stays up. Node.js applies these limits; Bun ignores them.
   *
   * Each limit is an integer. A heap that is too small for the converter to start can stop the
   * whole process, so the pool refuses values below the minimum with a `RangeError`. Other
   * field names throw a `TypeError`.
   */
  readonly resourceLimits?: {
    /** The main heap of each worker. From 64 to 1048576. */
    readonly maxOldGenerationSizeMb?: number;
    /** The heap for new objects of each worker. From 1 to 1048576. */
    readonly maxYoungGenerationSizeMb?: number;
  };
  /**
   * Export options for every document. The options of one document take priority over them,
   * and they take priority over the options module's options. The pool checks them when it
   * starts: a name that is not a pool export option throws a `TypeError`.
   */
  readonly defaults?: Omit<PdfPoolExportOptions, 'signal'>;
  /**
   * A module that each worker imports one time. Its default export gives the export options
   * that cannot cross threads: an options object, or a function that returns one. Use it for
   * font sources and image converters. Pass a file URL, such as
   * `new URL('./pdf-options.mjs', import.meta.url)`, or an absolute path. A relative path throws
   * a `TypeError`.
   *
   * If the module fails to load or its export is not valid, the pool fails for good:
   * {@link PdfExportPool.ready}, each document that waits, and each later document reject with
   * the module's own error. Create a new pool after you fix the module.
   */
  readonly optionsModule?: string | URL;
}

/** Options of {@link exportPdfBatch}: the pool's configuration and the order of results. @public */
export interface PdfExportBatchOptions extends PdfExportPoolOptions {
  /**
   * Give the results in input order. Defaults to true. A value that is not boolean throws a
   * `TypeError`. See {@link PdfPoolBatchOptions.ordered}.
   */
  readonly ordered?: boolean;
  /**
   * Start every worker and convert one empty document in each before the batch. Defaults to
   * false for a batch: a worker starts when a document needs it.
   */
  readonly warmUp?: boolean;
}

/**
 * The state of a pool.
 *
 * - `running`: the pool accepts documents.
 * - `closing`: `close()` was called, and documents in conversion still complete.
 * - `closed`: `close()` completed and every worker stopped.
 * - `failed`: the pool failed for good. It refuses every document with its failure. Create a
 *   new pool.
 * @public
 */
export type PdfExportPoolState = 'running' | 'closing' | 'closed' | 'failed';

/**
 * A point-in-time count of a pool's workers and documents. The counts from `completed` on
 * only grow.
 * @public
 */
export interface PdfExportPoolStats {
  /**
   * The state of the pool. After `close()`, it is `closing` or `closed`, also when the pool
   * failed before. Alert on `failed`: the pool then refuses every document.
   */
  readonly state: PdfExportPoolState;
  /**
   * Worker threads that the pool started and did not ask to stop, also those that still start.
   * A thread leaves this count when the pool asks it to stop, before the thread exits. 0 after
   * `close()`, and always 0 with `workers: 0`.
   */
  readonly workers: number;
  /** Documents in conversion. */
  readonly active: number;
  /**
   * Documents the pool accepted that are not in conversion yet, also those that wait for a
   * worker to start. At most `maxQueue` plus the free worker slots.
   */
  readonly queued: number;
  /** Documents that completed with a PDF. */
  readonly completed: number;
  /**
   * Accepted documents that completed with an error, for any reason: a conversion error, a
   * timeout, a cancellation in the queue or in conversion, a pool failure, or `close()`.
   */
  readonly failed: number;
  /**
   * Documents refused with {@link PdfPoolQueueFullError}. They never entered the queue and do
   * not count in `failed`.
   */
  readonly rejected: number;
  /**
   * Documents in `failed` that rejected with a `timedOut` {@link ExportResourceError}: after
   * `timeoutMs` in conversion or after `maxQueueWaitMs` in the queue. A deadline from a
   * `signal` rejects with `aborted` and does not count here.
   */
  readonly timedOut: number;
  /**
   * Workers the pool replaced after a limit, a cancellation, a timeout, or a failure. Workers
   * that `close()` stops do not count.
   */
  readonly replacedWorkers: number;
}

/** One document of a batch: its position in the input, and its PDF or its error. @public */
export type PdfBatchItem =
  | { readonly index: number; readonly ok: true; readonly result: PdfExportResult }
  | { readonly index: number; readonly ok: false; readonly error: unknown };

/**
 * Options of {@link PdfExportPool.close}. An unknown name, or a `force` that is not boolean,
 * rejects the returned promise with a `TypeError` and does not close the pool.
 * @public
 */
export interface PdfExportPoolCloseOptions {
  /**
   * Stop the workers now. Documents in conversion reject with an `aborted`
   * {@link ExportResourceError}. Defaults to false: documents in conversion complete first.
   */
  readonly force?: boolean;
}

/** A pool of worker threads that convert DOCX bytes to PDF. @public */
export interface PdfExportPool {
  /**
   * Convert one document in the next free worker. The result and the errors are the same as
   * those of `exportPdf`. The pool copies the bytes of `source` when you call it, so the caller
   * keeps its bytes and can change them after the call.
   *
   * `timeoutMs` counts from the moment a worker starts the document, not from this call. When
   * the converter does not stop by itself, the pool stops the worker up to 500 ms after the
   * deadline. Use `maxQueueWaitMs` to limit the wait in the queue.
   *
   * Rejects with {@link PdfPoolQueueFullError} when the queue is full, and with a `disposed`
   * {@link ExportResourceError} after `close()`. Invalid options reject with a `TypeError` or a
   * `RangeError`, as `exportPdf` does; the call does not throw.
   */
  exportPdf(source: Uint8Array, options?: PdfPoolExportOptions): Promise<PdfExportResult>;
  /**
   * Convert many documents. A document that fails gives an item with its error, and the batch
   * continues.
   *
   * The batch reads the next source only when the pool can accept it, also when other callers
   * use the same pool, so it never fails an item with {@link PdfPoolQueueFullError}. It also
   * reads at most two documents per worker ahead of the consumer, so a large batch does not
   * load into memory at one time.
   *
   * When the consumer stops early, documents of this batch that wait in the queue are
   * cancelled. Documents already in conversion complete, and their results are dropped. When
   * the sources throw, the batch first gives the results of the documents it read before, then
   * throws the error.
   *
   * The batch also stops when no document can be converted any more: after `close()`, after
   * the pool fails for good, or when the batch `signal` aborts. It then stops reading the
   * sources and closes them, gives the items of the documents it read before, and throws: a
   * `disposed` {@link ExportResourceError}, the pool's failure, or an `aborted`
   * {@link ExportResourceError}. Invalid options throw before the batch reads a source.
   *
   * The batch shares the queue with other callers. It keeps up to two documents for each
   * worker in the pool (two with `workers: 0`), in conversion or in the queue. Set `maxQueue`
   * to at least two times `workers` for each batch that can run at the same time, plus the room
   * that other callers need, or they get a {@link PdfPoolQueueFullError}.
   */
  exportMany(
    sources: Iterable<Uint8Array> | AsyncIterable<Uint8Array>,
    options?: PdfPoolBatchOptions
  ): AsyncGenerator<PdfBatchItem, void, undefined>;
  /**
   * Resolves when every worker that the pool started is ready for a document, and with
   * `workers: 0` and `warmUp`, when the calling thread is warm. Rejects with the options
   * module's error or a `workerStartFailed` error when the pool failed, and with a `disposed`
   * {@link ExportResourceError} after `close()`. The process stays alive while it waits.
   *
   * With `warmUp: false`, no worker starts before a document needs one, so it resolves at once
   * unless the pool waits to start a worker again after a failure.
   */
  ready(): Promise<void>;
  /** The state of the pool and its current counts. */
  stats(): PdfExportPoolStats;
  /**
   * Stop the pool. Documents that wait are refused with an `aborted` {@link ExportResourceError}.
   * Documents in conversion complete first, unless `force` is true. Later calls to `exportPdf`
   * reject with a `disposed` {@link ExportResourceError}. Calls after the first return the same
   * promise; a later call with `force` stops the documents in conversion now.
   */
  close(options?: PdfExportPoolCloseOptions): Promise<void>;
}

/** The pool's queue is full. Try again later, or raise `maxQueue`. @public */
export class PdfPoolQueueFullError extends Error {
  /** Always `poolQueueFull`. */
  readonly code = 'poolQueueFull';
  /** The `maxQueue` of the pool. */
  readonly limit: number;
  /** `workers` is the pool's worker count; with 0, the message does not name workers. */
  constructor(limit: number, workers?: number) {
    super(
      workers === 0
        ? `The PDF export pool is busy and the queue is at its limit (maxQueue: ${limit})`
        : `The PDF export pool is full: every worker is busy and the queue is at its limit (maxQueue: ${limit})`
    );
    this.name = 'PdfPoolQueueFullError';
    this.limit = limit;
  }
}

/**
 * Why the pool ended a document. Each value is the `reason` of a {@link PdfPoolError}.
 *
 * - `workerOutOfMemory`: the worker ran out of heap during this document.
 * - `workerStopped`: the worker stopped during this document for another reason.
 * - `workerStartFailed`: no worker could start, so the pool failed for good.
 * - `queueWaitTimeout`: the document waited longer than `maxQueueWaitMs`.
 * - `conversionTimeout`: the conversion ran longer than `timeoutMs`.
 * - `poolClosed`: the pool closed before or during the document.
 * - `batchStopped`: the batch stopped before the document started.
 * @public
 */
export type PdfPoolErrorReason =
  | 'workerOutOfMemory'
  | 'workerStopped'
  | 'workerStartFailed'
  | 'queueWaitTimeout'
  | 'conversionTimeout'
  | 'poolClosed'
  | 'batchStopped';

/**
 * The `cause` of each {@link ExportResourceError} that the pool makes itself. Read its `reason`
 * to tell the failures apart without the message. A cancellation through a `signal` keeps the
 * signal's reason as its `cause` instead.
 * @public
 */
export class PdfPoolError extends Error {
  /** Why the pool ended the document. */
  readonly reason: PdfPoolErrorReason;
  constructor(reason: PdfPoolErrorReason, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'PdfPoolError';
    this.reason = reason;
  }
}

export function integerOption(
  value: number | undefined,
  name: string,
  min: number,
  max: number
): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw new RangeError(`${name} must be an integer from ${min} to ${max}`);
  return value;
}

export function optionsModuleUrl(value: string | URL | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (value instanceof URL) return value.href;
  if (typeof value !== 'string') throw new TypeError('optionsModule must be a string or a URL');
  if (/^[a-z][a-z\d+.-]+:/i.test(value)) return value;
  // A relative path would depend on the working directory of the process.
  if (!isAbsolute(value))
    throw new TypeError(
      `optionsModule "${value}" is a relative path; pass an absolute path or ` +
        "new URL('./file.mjs', import.meta.url)"
    );
  return pathToFileURL(value).href;
}

/** Top-level names of {@link PdfExportPoolOptions}. */
const POOL_OPTION_NAMES: readonly string[] = [
  'workers',
  'maxQueue',
  'maxQueueWaitMs',
  'warmUp',
  'maxJobsPerWorker',
  'maxWorkerHeapBytes',
  'resourceLimits',
  'defaults',
  'optionsModule',
] satisfies readonly (keyof PdfExportPoolOptions)[];

/**
 * Throws a `TypeError` for a name that is not an option of the pool, or of `exportPdfBatch`
 * with `batch`. An export option gets a hint where it belongs.
 */
export function checkPoolOptionNames(options: object, batch: boolean): void {
  const exportOnly: readonly string[] = POOL_JOB_OPTION_NAMES;
  const moduleOnly: readonly string[] = POOL_MODULE_OPTION_NAMES;
  for (const [name, value] of Object.entries(options)) {
    if (value === undefined || POOL_OPTION_NAMES.includes(name)) continue;
    if (batch && name === 'ordered') continue;
    if (exportOnly.includes(name))
      throw new TypeError(`"${name}" is an export option; put it in defaults`);
    if (moduleOnly.includes(name))
      throw new TypeError(`"${name}" is an export option; give it in the pool's optionsModule`);
    if (name === 'signal')
      throw new TypeError('"signal" belongs to one document; give it in the options of exportPdf');
    throw new TypeError(`unknown ${batch ? 'batch' : 'pool'} option "${name}"`);
  }
}

/** The `force` of `close()` options; throws a `TypeError` for anything else. */
export function closeForce(options: unknown): boolean {
  if (options === undefined) return false;
  checkObject(options, 'close options');
  for (const [name, value] of Object.entries(options)) {
    if (name !== 'force') throw new TypeError(`unknown close option "${name}"`);
    if (value !== undefined && typeof value !== 'boolean')
      throw new TypeError('force must be boolean');
  }
  return options.force === true;
}

/** The largest heap limit the pool accepts, in megabytes. */
const MAX_HEAP_LIMIT_MB = 1_048_576;
/** The smallest limits in megabytes. A smaller heap can stop the process while a worker starts. */
const MIN_HEAP_LIMITS_MB = { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 1 } as const;

/** The pool's `resourceLimits`, checked, as a copy that holds only the known fields. */
export function workerResourceLimits(
  value: PdfExportPoolOptions['resourceLimits']
): { maxOldGenerationSizeMb?: number; maxYoungGenerationSizeMb?: number } | undefined {
  if (value === undefined) return undefined;
  checkObject(value, 'resourceLimits');
  const limits: { maxOldGenerationSizeMb?: number; maxYoungGenerationSizeMb?: number } = {};
  for (const [name, limit] of Object.entries(value)) {
    if (!Object.hasOwn(MIN_HEAP_LIMITS_MB, name))
      throw new TypeError(`unknown resourceLimits field "${name}"`);
    const key = name as keyof typeof MIN_HEAP_LIMITS_MB;
    if (limit === undefined) continue;
    if (typeof limit !== 'number') throw new TypeError(`resourceLimits.${key} must be a number`);
    limits[key] = integerOption(
      limit,
      `resourceLimits.${key}`,
      MIN_HEAP_LIMITS_MB[key],
      MAX_HEAP_LIMIT_MB
    );
  }
  return limits;
}

function checkObject(value: unknown, name: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new TypeError(`${name} must be an object`);
}

/** Throws a `TypeError` for an option name that a pool cannot send to a worker. */
function checkNames(options: Record<string, unknown>, allowSignal: boolean): void {
  const plain: readonly string[] = POOL_JOB_OPTION_NAMES;
  const moduleOnly: readonly string[] = POOL_MODULE_OPTION_NAMES;
  for (const [name, value] of Object.entries(options)) {
    if (value === undefined || plain.includes(name)) continue;
    if ((POOL_REFUSED_OPTION_NAMES as readonly string[]).includes(name))
      throw new TypeError(`${name} is not supported by the PDF export pool`);
    if (name === 'signal') {
      if (allowSignal) continue;
      throw new TypeError('signal belongs to one document; give it in the options of exportPdf');
    }
    if (moduleOnly.includes(name))
      throw new TypeError(
        `${name} cannot go to a worker thread; give it in the pool's optionsModule`
      );
    throw new TypeError(`unknown option "${name}"`);
  }
}

/** The pool's `defaults`, checked the way `exportPdf` checks options. */
export function poolDefaults(defaults: PdfExportPoolOptions['defaults']): WireJobOptions {
  if (defaults === undefined) return {};
  checkObject(defaults, 'defaults');
  checkNames(defaults, false);
  return jobOptions({}, defaults).wire;
}

/** The plain-data options of one document over the defaults, checked as `exportPdf` checks them. */
export function jobOptions(
  defaults: WireJobOptions,
  options: PdfPoolExportOptions
): { readonly wire: WireJobOptions; readonly timeoutMs: number } {
  checkObject(options, 'options');
  checkNames(options, true);
  const wire: Record<string, unknown> = {};
  for (const name of POOL_JOB_OPTION_NAMES) {
    // Only an omitted option inherits the default. Validate explicit nulls as in direct export.
    const supplied = options[name];
    const value = supplied === undefined ? defaults[name] : supplied;
    if (value !== undefined) wire[name] = value;
  }
  // The signal is checked as `exportPdf` checks it, and stays out of the wire options.
  const { timeoutMs } = validateOptions({ ...wire, signal: options.signal });
  return { wire, timeoutMs };
}
