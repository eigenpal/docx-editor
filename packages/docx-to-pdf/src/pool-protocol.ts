/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Messages between a PDF export pool and its worker threads.
import { ExportResourceError } from '@docx-editor.dev/core/export';
import type { HeadlessDocumentRejection } from '@docx-editor.dev/core/store';
import { PdfWorkLimitError } from './context.ts';
import {
  PdfDocumentOpenError,
  PdfEncodingError,
  PdfFidelityError,
  PdfOutputLimitError,
  PdfPageLimitError,
  type PdfDiagnostic,
  type PdfExportOptions,
  type PdfExportResult,
} from './types.ts';

/** The export options that are plain data, so a worker thread can receive them. */
export const POOL_JOB_OPTION_NAMES = [
  'fidelityPolicy',
  'fontPolicy',
  'comments',
  'timeoutMs',
  'maxOutputBytes',
  'maxPages',
  'useSystemFonts',
  'displayMode',
  // For w:autoHyphenation (CT_OnOff, ECMA-376 §17.15.1.10), pass the host language
  // when the style hierarchy omits w:lang (CT_Language, ECMA-376 §17.3.2.20).
  'defaultLanguage',
  'documentLigatures',
  'fontShaping',
  'revisionMarkup',
  'revisionAuthorSlots',
  'fieldDate',
  'resourceTimeoutMs',
  'fontResolutionTimeoutMs',
] as const satisfies readonly (keyof PdfExportOptions)[];

/** Export options that only the options module can give: they hold functions or font data. */
export const POOL_MODULE_OPTION_NAMES = [
  'fonts',
  'fallbackFonts',
  'lastResortFonts',
  'glyphFallbacks',
  'reportsStandIn',
  'onFontResolution',
  'imageDecodePort',
  'convertPreservedImage',
] as const satisfies readonly (keyof PdfExportOptions)[];

/** Internal export options that a pool refuses everywhere, also from the options module. */
export const POOL_REFUSED_OPTION_NAMES = ['singleReaderLayout'] as const;

/** Options that travel to a worker with each document. */
export type WireJobOptions = Pick<PdfExportOptions, (typeof POOL_JOB_OPTION_NAMES)[number]>;

/** What a worker thread starts with. */
export interface WorkerStart {
  /** URL of the module whose default export gives the options that cannot cross threads. */
  readonly optionsModule?: string;
  readonly warmUp: boolean;
  /** The pool's `defaults`. Warm-up uses them over the module's options, as documents do. */
  readonly defaults: WireJobOptions;
}

export type ToWorker = {
  readonly type: 'job';
  readonly id: number;
  readonly source: Uint8Array;
  readonly options: WireJobOptions;
};

export type FromWorker =
  | { readonly type: 'ready' }
  | { readonly type: 'failed'; readonly error: WireError }
  | {
      readonly type: 'done';
      readonly id: number;
      readonly heapBytes: number;
      readonly result?: PdfExportResult;
      readonly error?: WireError;
    };

/** Fields that every error keeps across the thread. */
interface WireErrorBase {
  /** The stack from the worker thread. */
  readonly stack?: string;
  readonly cause?: WireError;
}

/** An export error as plain data. A class instance does not keep its class across threads. */
export type WireError = WireErrorBase &
  (
    | { readonly kind: 'fidelity'; readonly diagnostics: readonly PdfDiagnostic[] }
    | {
        readonly kind: 'open';
        readonly reason: HeadlessDocumentRejection | 'aborted';
        readonly detail?: string;
      }
    | { readonly kind: 'pages' | 'output'; readonly limit: number; readonly actual: number }
    | {
        readonly kind: 'work';
        readonly limitKind?: PdfWorkLimitError['limitKind'];
        readonly limit?: number;
      }
    | {
        readonly kind: 'resource';
        readonly code: ExportResourceError['code'];
        readonly message: string;
      }
    | { readonly kind: 'encoding'; readonly message: string }
    | {
        /** Any other error. It decodes to a plain `Error`, `RangeError`, or `TypeError`. */
        readonly kind: 'error' | 'range' | 'type';
        readonly name: string;
        readonly message: string;
        readonly code?: string;
      }
  );

/** How many causes deep an error keeps its causes across the thread. */
const MAX_CAUSE_DEPTH = 4;

/** `String(value)` that never throws, also for an object without a prototype. */
export function stringOf(value: unknown): string {
  try {
    return String(value);
  } catch {
    try {
      return Object.prototype.toString.call(value);
    } catch {
      return 'unknown error';
    }
  }
}

/** The message of an error, or the value as a string. It never throws. */
export function messageOf(value: unknown): string {
  if (value instanceof Error) return safeString(() => value.message) ?? '';
  return stringOf(value);
}

/** An `Error` for any thrown value, so it is the same in a worker and in the calling thread. */
export function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(stringOf(value));
}

function safeString(read: () => unknown): string | undefined {
  try {
    const value = read();
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}

function encodeKind(error: unknown): WireError {
  if (error instanceof PdfFidelityError)
    return { kind: 'fidelity', diagnostics: error.diagnostics.map((item) => ({ ...item })) };
  if (error instanceof PdfDocumentOpenError)
    return { kind: 'open', reason: error.reason, detail: error.detail };
  if (error instanceof PdfPageLimitError)
    return { kind: 'pages', limit: error.limit, actual: error.actual };
  if (error instanceof PdfOutputLimitError)
    return { kind: 'output', limit: error.limit, actual: error.actual };
  if (error instanceof PdfWorkLimitError)
    return { kind: 'work', limitKind: error.limitKind, limit: error.limit };
  if (error instanceof ExportResourceError)
    return { kind: 'resource', code: error.code, message: error.message };
  if (error instanceof PdfEncodingError) return { kind: 'encoding', message: error.message };
  if (!(error instanceof Error)) return { kind: 'error', name: 'Error', message: stringOf(error) };
  const kind =
    error instanceof RangeError ? 'range' : error instanceof TypeError ? 'type' : 'error';
  const code = safeString(() => (error as { code?: unknown }).code);
  return {
    kind,
    name: safeString(() => error.name) ?? 'Error',
    message: safeString(() => error.message) ?? '',
    ...(code === undefined ? {} : { code }),
  };
}

/** The error as plain data, with its stack and its causes. */
export function encodeError(error: unknown, depth = 0): WireError {
  const wire = encodeKind(error);
  if (!(error instanceof Error)) return wire;
  const stack = safeString(() => error.stack);
  let cause: unknown;
  try {
    cause = error.cause;
  } catch {
    cause = undefined;
  }
  return {
    ...wire,
    ...(stack === undefined ? {} : { stack }),
    ...(cause === undefined || depth >= MAX_CAUSE_DEPTH
      ? {}
      : { cause: encodeError(cause, depth + 1) }),
  };
}

function decodeKind(error: WireError): Error {
  switch (error.kind) {
    case 'fidelity':
      return new PdfFidelityError(
        Object.freeze(error.diagnostics.map((item) => Object.freeze({ ...item })))
      );
    case 'open':
      return new PdfDocumentOpenError(error.reason, error.detail);
    case 'pages':
      return new PdfPageLimitError(error.limit, error.actual);
    case 'output':
      return new PdfOutputLimitError(error.limit, error.actual);
    case 'work':
      return new PdfWorkLimitError(error.limitKind, error.limit);
    case 'resource':
      return new ExportResourceError(error.code, error.message);
    case 'encoding':
      return new PdfEncodingError(error.message);
    case 'range':
    case 'type':
    case 'error': {
      const decoded =
        error.kind === 'range'
          ? new RangeError(error.message)
          : error.kind === 'type'
            ? new TypeError(error.message)
            : new Error(error.message);
      if (decoded.name !== error.name) decoded.name = error.name;
      if (error.code !== undefined) Object.assign(decoded, { code: error.code });
      return decoded;
    }
    default:
      return error satisfies never;
  }
}

/**
 * The error `exportPdf` would throw in the calling thread, with the same class and fields.
 * An error of another class decodes to a plain `Error` with its `name`, `message`, and `code`.
 * The decoded error keeps the worker's stack and its causes.
 */
export function decodeError(error: WireError): Error {
  const decoded = decodeKind(error);
  if (error.stack !== undefined) decoded.stack = error.stack;
  if (error.cause !== undefined)
    Object.defineProperty(decoded, 'cause', {
      value: decodeError(error.cause),
      writable: true,
      configurable: true,
    });
  return decoded;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * True for a message that the pool's own worker code sends. Code in an options module can post
 * other values on the same port; the pool ignores them.
 */
export function isWorkerMessage(message: unknown): message is FromWorker {
  if (!isObject(message)) return false;
  if (message.type === 'ready') return true;
  if (message.type === 'failed') return isObject(message.error);
  if (message.type !== 'done' || typeof message.id !== 'number') return false;
  if (typeof message.heapBytes !== 'number') return false;
  if (message.result !== undefined)
    return isObject(message.result) && message.result.bytes instanceof Uint8Array;
  return isObject(message.error);
}

/** {@link decodeError} that never throws: a malformed error decodes to a plain `Error`. */
export function decodeErrorSafely(error: WireError): Error {
  try {
    const decoded = decodeError(error);
    if (decoded instanceof Error) return decoded;
  } catch {
    // Malformed: answered below.
  }
  return new Error('The PDF export worker sent an error that the pool cannot read');
}

/**
 * A copy of exactly the bytes of `source` in an `ArrayBuffer` of their own, which the pool
 * transfers to a worker. A small view on a large or shared buffer then costs only its length.
 */
export function ownedCopy(source: Uint8Array): Uint8Array {
  const copy = new Uint8Array(source.byteLength);
  copy.set(source);
  return copy;
}

/**
 * The heap of a worker after a document, without the input and output bytes of that document.
 * The output moves to the pool and the input is garbage, so they do not count against
 * `maxWorkerHeapBytes`.
 */
export function retainedHeapBytes(
  heap: { readonly total_heap_size: number; readonly external_memory: number },
  releasedBytes: number
): number {
  return Math.max(0, heap.total_heap_size + heap.external_memory - releasedBytes);
}
