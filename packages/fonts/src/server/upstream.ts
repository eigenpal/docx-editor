// Shared by the request handler and the mirror: the store contract, the key check, and one
// verified download from the pinned upstream. Web standard only (fetch, streams, Web Crypto),
// so the handler entry stays free of `node:` imports.

import { EMOJI_FACES } from '../emoji-catalog.ts';
import { GOOGLE_FONT_FILE_KEY, googleFontUpstreams, type GoogleFontFile } from '../google-files.ts';

/**
 * One stored file as a stream, from {@link FontStore.open}.
 *
 * @public
 */
export interface FontStoreFile {
  /** The size of the stored file, in bytes. */
  readonly byteLength: number;
  /** The bytes, read in chunks. Cancel the stream to release the file without reading it. */
  readonly body: ReadableStream<Uint8Array>;
}

/**
 * Where a font server keeps verified catalog files, by key.
 *
 * `get` returns `undefined` for a key it does not hold. `put` receives only bytes whose
 * SHA-256 digest matches the key. `delete`, when present, removes a file whose bytes do not
 * match its key. `open`, when present, lets the handler stream a file that it has verified,
 * so a request holds one chunk in memory and not the whole file.
 *
 * @public
 */
export interface FontStore {
  /** The bytes stored under `key`, or `undefined` when the store does not hold it. */
  get(key: string): Promise<Uint8Array | undefined>;
  /** Store verified bytes under `key`, replacing any earlier bytes. */
  put(key: string, bytes: Uint8Array): Promise<void>;
  /** Remove the bytes under `key`. Optional. */
  delete?(key: string): Promise<void>;
  /** The file under `key` as a stream, or `undefined` when the store does not hold it. Optional. */
  open?(key: string): Promise<FontStoreFile | undefined>;
}

/** Whether `key` has the shape of a catalog key: 64 lowercase hex digits and `.ttf` or `.otf`. */
export const isFontKey = (key: string): boolean => GOOGLE_FONT_FILE_KEY.test(key);

/** One catalog file with the pinned upstream URL that serves it. */
export interface UpstreamFile {
  readonly file: GoogleFontFile;
  readonly url: string;
}

/**
 * The catalog files, filtered by serving family, keyed by key.
 *
 * @throws TypeError when a family is not in the catalog, so a typo never serves or mirrors
 * fewer files without a word.
 */
export function catalogFiles(options: {
  readonly families?: readonly string[];
  readonly cjk?: boolean;
}): ReadonlyMap<string, UpstreamFile> {
  const cjk = options.cjk === true;
  const all = googleFontUpstreams(cjk);
  if (!options.families) return all;
  // Emoji files are opt-in. The default Google Fonts mirror stays the same size.
  for (const face of EMOJI_FACES) all.set(face.key, { file: face, url: face.url });
  const families = new Set(options.families.map((family) => family.trim().toLowerCase()));
  const known = new Set([...all.values()].map((entry) => entry.file.family.toLowerCase()));
  const unknown = options.families.filter((family) => !known.has(family.trim().toLowerCase()));
  if (unknown.length > 0) {
    const regional = cjk
      ? new Set<string>()
      : new Set(
          [...googleFontUpstreams(true).values()].map((entry) => entry.file.family.toLowerCase())
        );
    const needCjk = unknown.filter((family) => regional.has(family.trim().toLowerCase()));
    const missing = unknown.filter((family) => !regional.has(family.trim().toLowerCase()));
    const parts: string[] = [];
    if (missing.length > 0) {
      parts.push(
        `Unknown font ${missing.length === 1 ? 'family' : 'families'}: ${missing.join(', ')}. ` +
          'Use serving names from googleFontFiles(), for example Carlito.'
      );
    }
    if (needCjk.length > 0) {
      parts.push(
        `${needCjk.join(', ')} ${needCjk.length === 1 ? 'needs' : 'need'} the cjk option.`
      );
    }
    throw new TypeError(parts.join(' '));
  }
  return new Map([...all].filter(([, entry]) => families.has(entry.file.family.toLowerCase())));
}

/**
 * Throw a clear error when Web Crypto is missing, before any request depends on it.
 * Node.js 20 and later, Bun, Deno, and edge runtimes have `globalThis.crypto.subtle`.
 */
export function requireWebCrypto(caller: string): SubtleCrypto {
  const subtle = (globalThis as { crypto?: { subtle?: SubtleCrypto } }).crypto?.subtle;
  if (!subtle || typeof subtle.digest !== 'function') {
    throw new Error(
      `${caller}: Web Crypto (globalThis.crypto.subtle) is not available. ` +
        'Use Node.js 20 or later, Bun, Deno, or an edge runtime.'
    );
  }
  return subtle;
}

const HEX = Array.from({ length: 256 }, (_, value) => value.toString(16).padStart(2, '0'));

/** `sha256:<hex>` of `bytes`, from Web Crypto. */
export async function sha256(bytes: Uint8Array): Promise<string> {
  const subtle = requireWebCrypto('sha256');
  const digest = new Uint8Array(await subtle.digest('SHA-256', bytes as BufferSource));
  let hex = 'sha256:';
  for (const byte of digest) hex += HEX[byte]!;
  return hex;
}

/** Whether `bytes` are exactly `file`: its size, then its digest. */
export async function isFile(file: GoogleFontFile, bytes: Uint8Array): Promise<boolean> {
  return bytes.byteLength === file.byteLength && (await sha256(bytes)) === file.hash;
}

/** Why a download failed. `hashMismatch` means bytes arrived that are not the file. */
export class UpstreamError extends Error {
  readonly code: 'upstreamFailed' | 'hashMismatch';
  readonly status: number | undefined;
  constructor(code: 'upstreamFailed' | 'hashMismatch', message: string, status?: number) {
    super(message);
    this.name = 'UpstreamError';
    this.code = code;
    this.status = status;
  }
}

/**
 * Download one file from its pinned upstream URL and verify it.
 *
 * The URL is a catalog constant; no request data enters it. A redirect is an error. Reading
 * stops at `byteLength + 1` bytes, so an oversized body never fills memory. The bytes return
 * only when their size and SHA-256 digest match the file.
 */
export async function download(
  entry: UpstreamFile,
  fetcher: typeof fetch,
  timeoutMs: number
): Promise<Uint8Array> {
  const signal = AbortSignal.timeout(timeoutMs);
  let response: Response;
  try {
    response = await fetcher(entry.url, { redirect: 'error', signal });
  } catch (error) {
    throw new UpstreamError('upstreamFailed', describe(error, signal));
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new UpstreamError('upstreamFailed', `HTTP ${response.status}`, response.status);
  }
  const limit = entry.file.byteLength;
  const bytes = new Uint8Array(limit + 1);
  let length = 0;
  try {
    if (!response.body) throw new UpstreamError('upstreamFailed', 'empty response');
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.byteLength > limit) {
        await reader.cancel().catch(() => {});
        throw new UpstreamError('hashMismatch', `body is larger than ${limit} bytes`);
      }
      bytes.set(value, length);
      length += value.byteLength;
    }
  } catch (error) {
    if (error instanceof UpstreamError) throw error;
    throw new UpstreamError('upstreamFailed', describe(error, signal));
  }
  const body = bytes.subarray(0, length);
  if (length !== limit) {
    throw new UpstreamError('hashMismatch', `unexpected byte length ${length}, expected ${limit}`);
  }
  const actual = await sha256(body);
  if (actual !== entry.file.hash) {
    throw new UpstreamError('hashMismatch', `unexpected digest ${actual}`);
  }
  return body;
}

function describe(error: unknown, signal: AbortSignal): string {
  if (signal.aborted) return 'timed out';
  return error instanceof Error ? error.message : String(error);
}
