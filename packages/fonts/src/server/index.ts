/**
 * `@docx-editor.dev/fonts/server` — serve the Google Fonts catalog from your own server.
 *
 * `createFontHandler()` returns a Web-standard `(request: Request) => Promise<Response>`
 * that serves catalog files by key. Mount it under any path, behind your own authentication,
 * and pass that path to `googleFonts({ source })`. It runs on any runtime with `fetch`,
 * streams, and Web Crypto: Node.js, Bun, Deno, and edge runtimes. It imports no Node built-in.
 *
 * @example A Next.js route handler at `app/api/fonts/[key]/route.ts`, for `source: '/api/fonts'`
 * ```ts
 * import { createFontHandler } from '@docx-editor.dev/fonts/server';
 *
 * const fonts = createFontHandler();
 * export const GET = (request: Request) => fonts(request);
 * export const HEAD = GET;
 * ```
 *
 * @packageDocumentation
 * @public
 */

import type { GoogleFontFile } from '../google-files.ts';
import {
  catalogFiles,
  download,
  isFile,
  isFontKey,
  requireWebCrypto,
  UpstreamError,
  type FontStore,
  type UpstreamFile,
} from './upstream.ts';

export type { FontStore, FontStoreFile } from './upstream.ts';
export type { GoogleFontFile } from '../google-files.ts';

/**
 * What {@link createFontHandler} serves and where it keeps files.
 *
 * @public
 */
export interface FontHandlerOptions {
  /**
   * Where verified files live. Defaults to memory, sized to hold every file the handler serves:
   * about 98 MB for the whole catalog, 122 MB with `cjk`, less with `allow`. A file enters
   * memory on its first request only. Use `directoryFontStore()` from
   * `@docx-editor.dev/fonts/server/node` to keep files on disk and stream them from there.
   */
  readonly store?: FontStore;
  /**
   * `'pinned'` (default): a file that the store lacks is downloaded once from its pinned
   * upstream URL, verified, and stored. `false`: serve the store only, and answer 404 for a
   * file it lacks. Use `false` with a directory that `docx-editor-fonts mirror` filled.
   */
  readonly upstream?: 'pinned' | false;
  /**
   * Serve only these families, by serving name (`Carlito`). Defaults to the whole catalog.
   * An unknown name throws a `TypeError` when the handler is created.
   */
  readonly allow?: readonly string[];
  /** Serve the four Chinese, Japanese, and Korean faces too. Defaults to `false`. */
  readonly cjk?: boolean;
  /**
   * The `Cache-Control` of a served file. Defaults to `'public, max-age=31536000, immutable'`.
   * A value that is not a valid header value throws a `TypeError` when the handler is created.
   */
  readonly cacheControl?: string;
  /** How long one upstream download may take, in milliseconds. Defaults to 15000. */
  readonly timeoutMs?: number;
  /** The transport for upstream downloads, for tests or a proxy. Defaults to the global `fetch`. */
  readonly fetch?: typeof fetch;
  /** Receives one event per outcome, for logs and metrics. See {@link FontHandlerEvent}. */
  readonly onEvent?: (event: FontHandlerEvent) => void;
  /**
   * Let pages on other origins read the files. Off by default: the handler then serves
   * same-origin pages only and sends `Cross-Origin-Resource-Policy: same-origin`. See
   * {@link FontHandlerCors}.
   */
  readonly cors?: FontHandlerCors;
}

/**
 * Cross-origin access to {@link createFontHandler}, for a font server on another origin than
 * the editor page.
 *
 * The handler compares the `Origin` request header with `origins`, and never reflects an
 * origin that is not in the list. For an allowed origin, each response carries
 * `Access-Control-Allow-Origin` and `Cross-Origin-Resource-Policy: cross-origin`. Every
 * response carries `Vary: Origin`. The handler answers an `OPTIONS` preflight from an allowed
 * origin with 204, and any other `OPTIONS` request with 403.
 *
 * A browser sends a preflight without credentials or custom headers. Let `OPTIONS` requests
 * reach the handler before your authentication check.
 *
 * @public
 */
export interface FontHandlerCors {
  /**
   * The origins that may read the files, each exactly as a browser sends it:
   * `https://app.example.com`, with no path and no trailing slash. `'*'` allows every origin
   * and cannot be combined with `credentials`.
   */
  readonly origins: readonly string[];
  /** The request headers a page may send, for the preflight. Defaults to `['authorization']`. */
  readonly headers?: readonly string[];
  /**
   * Allow cookies and HTTP authentication, for a source with `credentials: 'include'`. Defaults
   * to `false`. An `authorization` header from `source.headers` does not need it.
   */
  readonly credentials?: boolean;
  /** How long a browser may reuse a preflight answer, in seconds. Defaults to 600. */
  readonly maxAge?: number;
}

/**
 * The stable outcome codes of {@link FontHandlerEvent}.
 *
 * - `served`: a file was served (200).
 * - `notModified`: a matching `If-None-Match` was answered with 304 and no body.
 * - `fetched`: a file was downloaded from upstream and verified.
 * - `notInCatalog`: the path does not name a file this handler serves (404). With
 *   `upstream: false`, also a catalog file that the store lacks.
 * - `upstreamFailed`: an upstream download failed, or failed less than 30 seconds ago (502).
 * - `hashMismatch`: upstream bytes, or a stored file, do not match the key. A stored file is
 *   deleted when the store can delete.
 * - `storeFailed`: the store threw on a read or a write. The handler continues without it.
 *
 * A CORS preflight emits no event.
 *
 * @public
 */
export type FontHandlerEventCode =
  | 'served'
  | 'notModified'
  | 'fetched'
  | 'notInCatalog'
  | 'upstreamFailed'
  | 'hashMismatch'
  | 'storeFailed';

/**
 * One outcome of {@link createFontHandler}. It carries no request data: no URL, header, or
 * client address, and `key` only when the path holds a well-formed file key.
 *
 * @public
 */
export interface FontHandlerEvent {
  /** What happened. See {@link FontHandlerEventCode}. */
  readonly code: FontHandlerEventCode;
  /** The file key, when the request path ends with a well-formed one. */
  readonly key?: string;
  /** The HTTP status of the response, or of the upstream response for `upstreamFailed`. */
  readonly status: number;
}

const DEFAULT_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_UPSTREAM_DOWNLOADS = 4;
const FAILURE_MEMORY_MS = 30_000;
const DEFAULT_CORS_MAX_AGE = 600;
/** One chunk of a streamed response body. */
const CHUNK_BYTES = 64 * 1024;

/**
 * A request handler that serves catalog files by key, with no request to a third party from
 * the browser.
 *
 * The key is the last path segment: `<64 lowercase hex digits>.<ttf|otf>`, from
 * `googleFontFiles()`. Any other path answers 404, and the query string is ignored. The handler
 * answers `GET` and `HEAD`, and 405 for other methods. With `cors`, it also answers `OPTIONS`
 * preflights. A served file carries an `ETag`, and a matching `If-None-Match` answers 304.
 *
 * Each response body streams in 64 KB chunks. A file that the handler has verified streams
 * from a store with `open`, such as `directoryFontStore()`, so concurrent requests do not hold
 * whole files in memory. The first read of a stored file is verified once, even under
 * concurrent requests.
 *
 * A file that the store lacks is downloaded once from its pinned upstream URL, even under
 * concurrent requests. A redirect is an error, the download stops past the expected size, and
 * the bytes are stored and served only after their SHA-256 digest matches the key. A failed
 * download answers 502 for 30 seconds before the next attempt.
 *
 * The handler does no authentication or rate limiting. Put your own in front of it.
 *
 * @throws TypeError when `allow` names an unknown family, or `cors` or `cacheControl` is invalid.
 * @throws Error when the runtime has no Web Crypto (`globalThis.crypto.subtle`).
 *
 * @example Bun, for `source: '/fonts'`
 * ```ts
 * import { createFontHandler } from '@docx-editor.dev/fonts/server';
 *
 * const fonts = createFontHandler({ cjk: true });
 * Bun.serve({ routes: { '/fonts/:key': (request) => fonts(request) } });
 * ```
 *
 * @public
 */
export function createFontHandler(
  options: FontHandlerOptions = {}
): (request: Request) => Promise<Response> {
  requireWebCrypto('createFontHandler');
  const files = catalogFiles({
    ...(options.allow ? { families: options.allow } : {}),
    cjk: options.cjk === true,
  });
  const cors = corsPolicy(options.cors);
  let servedBytes = 0;
  for (const { file } of files.values()) servedBytes += file.byteLength;
  const store = options.store ?? memoryFontStore(servedBytes);
  const fetcher = options.fetch ?? fetch;
  const upstream = options.upstream ?? 'pinned';
  const cacheControl = options.cacheControl ?? DEFAULT_CACHE_CONTROL;
  // A line break or a NUL would fail on each request, after the store opened a file.
  if (typeof cacheControl !== 'string' || /[\r\n\0]/.test(cacheControl)) {
    throw new TypeError('createFontHandler: cacheControl is not a valid header value.');
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError(`Invalid timeoutMs: ${String(timeoutMs)}. Use a positive number.`);
  }
  /** Keys whose stored bytes this process has verified. */
  const verified = new Set<string>();
  /** One verifying read per key at a time. */
  const reading = new Map<string, Promise<Uint8Array | undefined>>();
  /** One download per key at a time. */
  const inFlight = new Map<string, Promise<Uint8Array>>();
  /** Keys whose last download failed, with the time to try again. */
  const failedUntil = new Map<string, number>();
  const slots = semaphore(MAX_UPSTREAM_DOWNLOADS);

  const emit = (event: FontHandlerEvent): void => {
    try {
      options.onEvent?.(event);
    } catch {
      // An observer never changes a response.
    }
  };

  /** Stored bytes, verified once per process; `undefined` when absent or invalid. */
  const readStore = async (key: string, file: GoogleFontFile): Promise<Uint8Array | undefined> => {
    let bytes: Uint8Array | undefined;
    try {
      bytes = await store.get(key);
    } catch {
      emit({ code: 'storeFailed', key, status: 500 });
      return undefined;
    }
    if (!bytes) return undefined;
    if (verified.has(key)) return bytes;
    if (await isFile(file, bytes)) {
      verified.add(key);
      return bytes;
    }
    emit({ code: 'hashMismatch', key, status: 500 });
    try {
      await store.delete?.(key);
    } catch {
      emit({ code: 'storeFailed', key, status: 500 });
    }
    return undefined;
  };

  /** {@link readStore} with one read per key at a time. */
  const fromStore = (key: string, file: GoogleFontFile): Promise<Uint8Array | undefined> => {
    let pending = reading.get(key);
    if (!pending) {
      pending = readStore(key, file);
      const settled = pending;
      void settled.finally(() => reading.delete(key));
      reading.set(key, settled);
    }
    return pending;
  };

  /**
   * A verified file as a stream from the store, or `undefined` to read and verify it again.
   * A file whose size changed on disk is verified again.
   */
  const openVerified = async (key: string, file: GoogleFontFile) => {
    if (!store.open || !verified.has(key)) return undefined;
    let opened;
    try {
      opened = await store.open(key);
    } catch {
      emit({ code: 'storeFailed', key, status: 500 });
      return undefined;
    }
    if (opened && opened.byteLength === file.byteLength) return opened;
    verified.delete(key);
    await opened?.body.cancel().catch(() => {});
    return undefined;
  };

  const fetchOnce = (key: string, entry: UpstreamFile): Promise<Uint8Array> => {
    let pending = inFlight.get(key);
    if (!pending) {
      pending = slots(() => download(entry, fetcher, timeoutMs)).then(
        async (bytes) => {
          verified.add(key);
          emit({ code: 'fetched', key, status: 200 });
          try {
            await store.put(key, bytes);
          } catch {
            emit({ code: 'storeFailed', key, status: 500 });
          }
          return bytes;
        },
        (error: unknown) => {
          failedUntil.set(key, Date.now() + FAILURE_MEMORY_MS);
          const code = error instanceof UpstreamError ? error.code : 'upstreamFailed';
          const status = error instanceof UpstreamError ? (error.status ?? 502) : 502;
          emit({ code, key, status });
          throw error;
        }
      );
      const settled = pending;
      void settled.then(
        () => inFlight.delete(key),
        () => inFlight.delete(key)
      );
      inFlight.set(key, settled);
    }
    return pending;
  };

  const serve = async (request: Request): Promise<Response> => {
    if (request.method === 'OPTIONS' && cors) return preflight(request, cors);
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return plain(405, 'Method Not Allowed', { allow: cors ? 'GET, HEAD, OPTIONS' : 'GET, HEAD' });
    }
    const head = request.method === 'HEAD';
    // The last path segment, exactly as sent: no decoding, so `..%2f` stays a non-key.
    const pathname = new URL(request.url).pathname;
    const key = pathname.slice(pathname.lastIndexOf('/') + 1);
    const entry = isFontKey(key) ? files.get(key) : undefined;
    if (!entry) {
      emit({ code: 'notInCatalog', ...(isFontKey(key) ? { key } : {}), status: 404 });
      return plain(404, 'Not Found');
    }
    const etag = `"${key.slice(0, 64)}"`;
    const cacheHeaders = { etag, 'cache-control': cacheControl };
    if (matchesEtag(request.headers.get('if-none-match'), etag)) {
      emit({ code: 'notModified', key, status: 304 });
      return new Response(null, { status: 304, headers: { ...cacheHeaders, ...SECURITY } });
    }
    const fileHeaders = {
      'content-type': key.endsWith('.otf') ? 'font/otf' : 'font/ttf',
      'content-length': String(entry.file.byteLength),
      ...cacheHeaders,
      ...SECURITY,
    };
    const opened = await openVerified(key, entry.file);
    if (opened) {
      if (head) await opened.body.cancel().catch(() => {});
      emit({ code: 'served', key, status: 200 });
      return new Response(head ? null : opened.body, { status: 200, headers: fileHeaders });
    }
    let bytes = await fromStore(key, entry.file);
    if (!bytes) {
      if (upstream === false) {
        emit({ code: 'notInCatalog', key, status: 404 });
        return plain(404, 'Not Found');
      }
      const retryAt = failedUntil.get(key);
      if (retryAt !== undefined && retryAt > Date.now()) {
        emit({ code: 'upstreamFailed', key, status: 502 });
        return plain(502, 'Bad Gateway');
      }
      failedUntil.delete(key);
      try {
        bytes = await fetchOnce(key, entry);
      } catch {
        return plain(502, 'Bad Gateway');
      }
    }
    emit({ code: 'served', key, status: 200 });
    return new Response(head ? null : streamBytes(bytes), { status: 200, headers: fileHeaders });
  };

  if (!cors) return serve;
  return async (request) => withCors(await serve(request), request, cors);
}

interface CorsPolicy {
  readonly any: boolean;
  readonly origins: ReadonlySet<string>;
  readonly headers: string;
  readonly credentials: boolean;
  readonly maxAge: number;
}

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/** The `cors` option, checked when the handler is created. */
function corsPolicy(option: FontHandlerCors | undefined): CorsPolicy | undefined {
  if (option === undefined) return undefined;
  const fail = (message: string): never => {
    throw new TypeError(`createFontHandler: cors.${message}`);
  };
  if (!Array.isArray(option.origins) || option.origins.length === 0) {
    fail('origins must list at least one origin, for example https://app.example.com.');
  }
  const any = option.origins.includes('*');
  for (const origin of option.origins) {
    if (origin === '*') continue;
    let parsed: URL | undefined;
    try {
      parsed = new URL(origin);
    } catch {
      parsed = undefined;
    }
    if (!parsed || parsed.origin === 'null' || parsed.origin !== origin) {
      fail(
        `origins: ${JSON.stringify(origin)} is not an origin. ` +
          'Write the scheme, host, and port only, for example https://app.example.com.'
      );
    }
  }
  const credentials = option.credentials === true;
  if (any && credentials) fail("credentials cannot be combined with the origin '*'.");
  const headers = option.headers ?? ['authorization'];
  for (const header of headers) {
    if (!HEADER_NAME.test(header)) fail(`headers: ${JSON.stringify(header)} is not a header name.`);
  }
  const maxAge = option.maxAge ?? DEFAULT_CORS_MAX_AGE;
  if (!Number.isInteger(maxAge) || maxAge < 0) fail('maxAge must be a whole number of seconds.');
  return {
    any,
    origins: new Set(option.origins),
    headers: headers.map((header) => header.toLowerCase()).join(', '),
    credentials,
    maxAge,
  };
}

/** The allowed origin of `request`, or `undefined` when it sends none or one not in the list. */
function allowedOrigin(request: Request, cors: CorsPolicy): string | undefined {
  const origin = request.headers.get('origin');
  if (origin === null) return cors.any ? '*' : undefined;
  if (cors.origins.has(origin)) return origin;
  return cors.any ? '*' : undefined;
}

/** Add the CORS response headers. `Vary: Origin` goes on every response. */
function withCors(response: Response, request: Request, cors: CorsPolicy): Response {
  const origin = allowedOrigin(request, cors);
  response.headers.append('vary', 'origin');
  if (origin === undefined) return response;
  response.headers.set('access-control-allow-origin', origin);
  if (cors.credentials) response.headers.set('access-control-allow-credentials', 'true');
  response.headers.set('cross-origin-resource-policy', 'cross-origin');
  return response;
}

/** The answer to an `OPTIONS` request: 204 for a preflight from an allowed origin, else 403. */
function preflight(request: Request, cors: CorsPolicy): Response {
  const method = request.headers.get('access-control-request-method');
  const origin = request.headers.get('origin');
  if (origin === null || method === null || allowedOrigin(request, cors) === undefined) {
    return plain(403, 'Forbidden');
  }
  if (method !== 'GET' && method !== 'HEAD') return plain(403, 'Forbidden');
  return new Response(null, {
    status: 204,
    headers: {
      'access-control-allow-methods': 'GET, HEAD',
      'access-control-allow-headers': cors.headers,
      'access-control-max-age': String(cors.maxAge),
      'cache-control': 'no-store',
      ...SECURITY,
    },
  });
}

/** `bytes` as a stream of 64 KB views, so a response never copies the whole file at once. */
function streamBytes(bytes: Uint8Array): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const end = Math.min(offset + CHUNK_BYTES, bytes.byteLength);
      controller.enqueue(bytes.subarray(offset, end));
      offset = end;
      if (offset >= bytes.byteLength) controller.close();
    },
  });
}

const SECURITY = {
  'x-content-type-options': 'nosniff',
  'cross-origin-resource-policy': 'same-origin',
} as const;

function plain(status: number, text: string, extra: Record<string, string> = {}): Response {
  return new Response(text, {
    status,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      ...SECURITY,
      ...extra,
    },
  });
}

/** Whether an `If-None-Match` value names `etag`: a list, weak tags, or `*`. */
function matchesEtag(header: string | null, etag: string): boolean {
  if (!header) return false;
  return header
    .split(',')
    .map((tag) => tag.trim().replace(/^W\//, ''))
    .some((tag) => tag === '*' || tag === etag);
}

/** Run at most `limit` tasks at once; the rest wait in order. */
function semaphore(limit: number): <T>(task: () => Promise<T>) => Promise<T> {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async (task) => {
    if (running >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
    running += 1;
    try {
      return await task();
    } finally {
      running -= 1;
      waiting.shift()?.();
    }
  };
}

/**
 * The default store: verified files in memory, least recently used first out. The handler
 * sizes it to the files it serves, so a scan of every key evicts nothing and never drives
 * repeated upstream downloads.
 */
function memoryFontStore(maxBytes: number): FontStore {
  const entries = new Map<string, Uint8Array>();
  let total = 0;
  return {
    get(key) {
      const bytes = entries.get(key);
      if (bytes) {
        entries.delete(key);
        entries.set(key, bytes);
      }
      return Promise.resolve(bytes);
    },
    put(key, bytes) {
      const previous = entries.get(key);
      if (previous) {
        entries.delete(key);
        total -= previous.byteLength;
      }
      if (bytes.byteLength > maxBytes) return Promise.resolve();
      entries.set(key, bytes);
      total += bytes.byteLength;
      for (const [oldest, old] of entries) {
        if (total <= maxBytes) break;
        entries.delete(oldest);
        total -= old.byteLength;
      }
      return Promise.resolve();
    },
    delete(key) {
      const bytes = entries.get(key);
      if (bytes) {
        entries.delete(key);
        total -= bytes.byteLength;
      }
      return Promise.resolve();
    },
  };
}
