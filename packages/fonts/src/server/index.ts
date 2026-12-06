/**
 * `@docx-editor.dev/fonts/server` — serve the Google Fonts catalog from your own server.
 *
 * `createFontHandler()` returns a Web-standard `(request: Request) => Promise<Response>`
 * that serves catalog files by key. Mount it under any path, behind your own authentication,
 * and pass that path to `googleFonts({ source })`. It runs on any runtime with `fetch`,
 * streams, and Web Crypto: Node.js, Bun, Deno, and edge runtimes. It imports no Node built-in.
 *
 * @example A Next.js route handler at `app/api/fonts/[key]/route.ts`
 * ```ts
 * import { createFontHandler } from '@docx-editor.dev/fonts/server';
 *
 * const fonts = createFontHandler();
 * export const GET = fonts;
 * export const HEAD = fonts;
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
  UpstreamError,
  type FontStore,
  type UpstreamFile,
} from './upstream.ts';

export type { FontStore } from './upstream.ts';
export type { GoogleFontFile } from '../google-files.ts';

/**
 * What {@link createFontHandler} serves and where it keeps files.
 *
 * @public
 */
export interface FontHandlerOptions {
  /**
   * Where verified files live. Defaults to memory: 64 MB, least recently used first out. Use
   * `directoryFontStore()` from `@docx-editor.dev/fonts/server/node` to keep files on disk.
   */
  readonly store?: FontStore;
  /**
   * `'pinned'` (default): a file that the store lacks is downloaded once from its pinned
   * upstream URL, verified, and stored. `false`: serve the store only, and answer 404 for a
   * file it lacks. Use `false` with a directory that `docx-editor-fonts mirror` filled.
   */
  readonly upstream?: 'pinned' | false;
  /** Serve only these families, by serving name (`Carlito`). Defaults to the whole catalog. */
  readonly allow?: readonly string[];
  /** Serve the four Chinese, Japanese, and Korean faces too. Defaults to `false`. */
  readonly cjk?: boolean;
  /** The `Cache-Control` of a served file. Defaults to `'public, max-age=31536000, immutable'`. */
  readonly cacheControl?: string;
  /** How long one upstream download may take, in milliseconds. Defaults to 15000. */
  readonly timeoutMs?: number;
  /** The transport for upstream downloads, for tests or a proxy. Defaults to the global `fetch`. */
  readonly fetch?: typeof fetch;
  /** Receives one event per outcome, for logs and metrics. See {@link FontHandlerEvent}. */
  readonly onEvent?: (event: FontHandlerEvent) => void;
}

/**
 * The stable outcome codes of {@link FontHandlerEvent}.
 *
 * - `served`: a file was served (200).
 * - `fetched`: a file was downloaded from upstream and verified.
 * - `notInCatalog`: the path does not name a file this handler serves (404). With
 *   `upstream: false`, also a catalog file that the store lacks.
 * - `upstreamFailed`: an upstream download failed, or failed less than 30 seconds ago (502).
 * - `hashMismatch`: upstream bytes, or a stored file, do not match the key. A stored file is
 *   deleted when the store can delete.
 * - `storeFailed`: the store threw on a read or a write. The handler continues without it.
 *
 * @public
 */
export type FontHandlerEventCode =
  'served' | 'fetched' | 'notInCatalog' | 'upstreamFailed' | 'hashMismatch' | 'storeFailed';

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
const MEMORY_STORE_BYTES = 64 * 1024 * 1024;

/**
 * A request handler that serves catalog files by key, with no request to a third party from
 * the browser.
 *
 * The key is the last path segment: `<64 lowercase hex digits>.<ttf|otf>`, from
 * `googleFontFiles()`. Any other path answers 404, and the query string is ignored. The handler
 * answers `GET` and `HEAD`, and 405 for other methods. A served file carries an `ETag`, and a
 * matching `If-None-Match` answers 304.
 *
 * A file that the store lacks is downloaded once from its pinned upstream URL, even under
 * concurrent requests. A redirect is an error, the download stops past the expected size, and
 * the bytes are stored and served only after their SHA-256 digest matches the key. A failed
 * download answers 502 for 30 seconds before the next attempt.
 *
 * The handler does no authentication or rate limiting. Put your own in front of it.
 *
 * @example Bun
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
  const files = catalogFiles({
    ...(options.allow ? { families: options.allow } : {}),
    cjk: options.cjk === true,
  });
  const store = options.store ?? memoryFontStore(MEMORY_STORE_BYTES);
  const fetcher = options.fetch ?? fetch;
  const upstream = options.upstream ?? 'pinned';
  const cacheControl = options.cacheControl ?? DEFAULT_CACHE_CONTROL;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  /** Keys whose stored bytes this process has verified. */
  const verified = new Set<string>();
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
  const fromStore = async (key: string, file: GoogleFontFile): Promise<Uint8Array | undefined> => {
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

  return async (request: Request): Promise<Response> => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return plain(405, 'Method Not Allowed', { allow: 'GET, HEAD' });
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
      emit({ code: 'served', key, status: 304 });
      return new Response(null, { status: 304, headers: { ...cacheHeaders, ...SECURITY } });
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
    return new Response(head ? null : (bytes as Uint8Array<ArrayBuffer>), {
      status: 200,
      headers: {
        'content-type': key.endsWith('.otf') ? 'font/otf' : 'font/ttf',
        'content-length': String(bytes.byteLength),
        ...cacheHeaders,
        ...SECURITY,
      },
    });
  };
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

/** The default store: verified files in memory, least recently used first out. */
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
