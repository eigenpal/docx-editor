/**
 * `@docx-editor.dev/fonts/server/node` — keep the Google Fonts catalog on your own disk.
 *
 * `mirrorFonts()` downloads the pinned catalog files into a directory, verified by SHA-256.
 * Serve that directory as static files and pass its URL to `googleFonts({ source })`.
 * `directoryFontStore()` lets `createFontHandler()` from `@docx-editor.dev/fonts/server` keep
 * its files in a directory.
 *
 * @example Mirror the catalog into a public directory
 * ```ts
 * import { mirrorFonts } from '@docx-editor.dev/fonts/server/node';
 *
 * const report = await mirrorFonts({ directory: 'public/fonts' });
 * ```
 *
 * @packageDocumentation
 * @public
 */

import emojiNotices from '../../licenses/EMOJI-NOTICES.txt';
import { EMOJI_FACES } from '../emoji-catalog.ts';
import { emojiFonts, type EmojiFontsResolver } from '../emoji.ts';
export type {
  EmojiFontsResolver,
  DefaultFontFaceRequest,
  DefaultFontsFragment,
  DefaultFontSource,
  DefaultFontSubstitution,
  DefaultFontLoadFailure,
  FontOriginRequest,
  FontResolverMark,
  ResolvedFontFace,
} from '../emoji.ts';
import { randomBytes } from 'node:crypto';
import {
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
  type FileHandle,
} from 'node:fs/promises';
import { join } from 'node:path';
import {
  catalogFiles,
  download,
  isFile,
  isFontKey,
  requireWebCrypto,
  type FontStore,
  type FontStoreFile,
  type UpstreamFile,
} from './upstream.ts';

export type { FontStore, FontStoreFile } from './upstream.ts';
export type { GoogleFontFile } from '../google-files.ts';

/**
 * A {@link FontStore} over one directory. Each file is `<directory>/<key>`.
 *
 * The store joins only a key that matches the catalog key shape, so a request path can never
 * leave the directory. `put` writes a temporary file and renames it, so a reader never sees
 * a partial file. The directory is created on the first `put`, which also removes temporary
 * files that an earlier process left behind.
 *
 * `open` streams a file in 64 KB chunks, so `createFontHandler()` serves a verified file
 * without reading it whole. The handler verifies each file once per process, and again when
 * its size changes. Restart the handler after you replace files in the directory by hand.
 *
 * @public
 */
export function directoryFontStore(directory: string): FontStore {
  const pathOf = (key: string): string | undefined =>
    isFontKey(key) ? join(directory, key) : undefined;
  let swept: Promise<void> | undefined;
  return {
    async get(key) {
      const path = pathOf(key);
      if (!path) return undefined;
      try {
        return new Uint8Array(await readFile(path));
      } catch (error) {
        if ((error as { code?: string }).code === 'ENOENT') return undefined;
        throw error;
      }
    },
    async put(key, bytes) {
      const path = pathOf(key);
      if (!path) throw new TypeError(`Not a font file key: ${JSON.stringify(key)}`);
      await mkdir(directory, { recursive: true });
      swept ??= removeStaleTemporaries(directory);
      await swept;
      await writeAtomically(path, bytes);
    },
    async delete(key) {
      const path = pathOf(key);
      if (path) await rm(path, { force: true });
    },
    async open(key) {
      const path = pathOf(key);
      if (!path) return undefined;
      let handle: FileHandle;
      try {
        handle = await open(path, 'r');
      } catch (error) {
        if ((error as { code?: string }).code === 'ENOENT') return undefined;
        throw error;
      }
      try {
        // The size of the opened file: a later rename replaces the path, not this handle.
        const { size } = await handle.stat();
        return { byteLength: size, body: fileStream(handle) } satisfies FontStoreFile;
      } catch (error) {
        await handle.close().catch(() => {});
        throw error;
      }
    },
  };
}

const CHUNK_BYTES = 64 * 1024;

/** The file behind `handle` as a stream of 64 KB chunks. The handle closes at the end. */
function fileStream(handle: FileHandle): ReadableStream<Uint8Array> {
  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await handle.close().catch(() => {});
  };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const buffer = new Uint8Array(CHUNK_BYTES);
        const { bytesRead } = await handle.read(buffer, 0, CHUNK_BYTES, null);
        if (bytesRead === 0) {
          await close();
          controller.close();
          return;
        }
        controller.enqueue(buffer.subarray(0, bytesRead));
      } catch (error) {
        await close();
        controller.error(error);
      }
    },
    cancel: close,
  });
}

/** A temporary file of {@link writeAtomically}: `<key>.<pid>.<12 hex digits>.tmp`. */
const TEMPORARY = /^[0-9a-f]{64}\.(?:ttf|otf)\.\d+\.[0-9a-f]{12}\.tmp$/;
/** A temporary file older than this belongs to a write that stopped. A write takes less. */
const STALE_TEMPORARY_MS = 60_000;

/** Remove temporary files that a stopped process left in `directory`. */
async function removeStaleTemporaries(directory: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    return;
  }
  const cutoff = Date.now() - STALE_TEMPORARY_MS;
  await Promise.all(
    names
      .filter((name) => TEMPORARY.test(name))
      .map(async (name) => {
        const path = join(directory, name);
        try {
          if ((await stat(path)).mtimeMs < cutoff) await rm(path, { force: true });
        } catch {
          // Another process removed or renamed it first.
        }
      })
  );
}

async function writeAtomically(path: string, bytes: Uint8Array): Promise<void> {
  const temporary = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(temporary, bytes);
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/**
 * What {@link mirrorFonts} does.
 *
 * @public
 */
export interface MirrorFontsOptions {
  /** The directory to fill. It is created when it does not exist. */
  readonly directory: string;
  /**
   * Only these families, by serving name. Name Twemoji Mozilla and Noto Emoji explicitly.
   * Omit this option for the Google Fonts catalog. An unknown name throws a `TypeError`.
   */
  readonly families?: readonly string[];
  /** Include the four Chinese, Japanese, and Korean faces (23.6 MB). Defaults to `false`. */
  readonly cjk?: boolean;
  /**
   * Downloads at once: a positive integer, at most 16. Defaults to 4. Any other value throws
   * a `RangeError`.
   */
  readonly concurrency?: number;
  /**
   * Download nothing: only report the files that are missing or do not match their key.
   * Use it in CI to find a mirror that is older than the installed package.
   */
  readonly check?: boolean;
  /** The transport for the downloads, for tests or a proxy. Defaults to the global `fetch`. */
  readonly fetch?: typeof fetch;
}

/**
 * The result of {@link mirrorFonts}. Each list holds file keys.
 *
 * @public
 */
export interface MirrorReport {
  /** The number of catalog files the mirror must hold. */
  readonly total: number;
  /** Files that were already present and valid. */
  readonly present: number;
  /** Files this run downloaded and wrote. */
  readonly downloaded: readonly string[];
  /** With `check`: files that are absent. */
  readonly missing: readonly string[];
  /** With `check`: files whose bytes do not match their key. Without it, these are replaced. */
  readonly invalid: readonly string[];
  /** Files that could not be read, downloaded, or written, with the cause. */
  readonly failed: readonly { readonly key: string; readonly diagnostic: string }[];
  /** `true` when the mirror holds every file, each valid. */
  readonly ok: boolean;
}

/** One download may take this long. The largest file is 8.5 MB. */
const DOWNLOAD_TIMEOUT_MS = 120_000;
const MAX_CONCURRENCY = 16;

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Fill `directory` with the pinned catalog files, each named by its key.
 *
 * The call is idempotent: a valid file stays, an invalid one is downloaded again, and each
 * write is atomic. Every download is checked against its size and SHA-256 digest before it is
 * written. A file that cannot be read or downloaded goes into `failed`, and the run continues
 * with the other files. Temporary files that a stopped run left behind are removed. With
 * `check`, nothing is downloaded or removed, and the report lists what is wrong.
 *
 * @throws TypeError when `families` names an unknown family.
 * @throws RangeError when `concurrency` is not a positive integer.
 * @throws Error when the runtime has no Web Crypto (`globalThis.crypto.subtle`).
 *
 * @example Fill the directory, then fail a CI job when it falls behind
 * ```ts
 * await mirrorFonts({ directory: 'public/fonts' });
 * const { ok } = await mirrorFonts({ directory: 'public/fonts', check: true });
 * ```
 *
 * @public
 */
export async function mirrorFonts(options: MirrorFontsOptions): Promise<MirrorReport> {
  requireWebCrypto('mirrorFonts');
  const files = catalogFiles(options);
  const requested = options.concurrency ?? 4;
  if (!Number.isInteger(requested) || requested < 1) {
    throw new RangeError(
      `mirrorFonts: concurrency must be a positive integer, not ${String(options.concurrency)}.`
    );
  }
  const concurrency = Math.min(MAX_CONCURRENCY, requested);
  const store = directoryFontStore(options.directory);
  const fetcher = options.fetch ?? fetch;
  if (!options.check) await removeStaleTemporaries(options.directory);
  const downloaded: string[] = [];
  const missing: string[] = [];
  const invalid: string[] = [];
  const failed: { key: string; diagnostic: string }[] = [];
  let present = 0;

  const visit = async ([key, entry]: readonly [string, UpstreamFile]): Promise<void> => {
    let bytes: Uint8Array | undefined;
    try {
      bytes = await store.get(key);
    } catch (error) {
      failed.push({ key, diagnostic: `cannot read: ${messageOf(error)}` });
      return;
    }
    if (bytes && (await isFile(entry.file, bytes))) {
      present += 1;
      return;
    }
    if (options.check) {
      (bytes ? invalid : missing).push(key);
      return;
    }
    if (bytes) invalid.push(key);
    try {
      await store.put(key, await download(entry, fetcher, DOWNLOAD_TIMEOUT_MS));
      downloaded.push(key);
    } catch (error) {
      failed.push({ key, diagnostic: messageOf(error) });
    }
  };

  // The notices travel with the mirror, including when a host copies it without npm.
  // Check before writing fonts so a failed notice write cannot leave a partial distribution.
  if (EMOJI_FACES.some((face) => files.has(face.key))) {
    const key = 'EMOJI-NOTICES.txt';
    const path = join(options.directory, key);
    try {
      const text = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return undefined;
        throw error;
      });
      if (text !== emojiNotices) {
        if (options.check) (text === undefined ? missing : invalid).push(key);
        else {
          await mkdir(options.directory, { recursive: true });
          await writeAtomically(path, new TextEncoder().encode(emojiNotices));
        }
      }
    } catch (error) {
      failed.push({ key, diagnostic: messageOf(error) });
    }
  }

  const queue = failed.length && !options.check ? [] : [...files];
  await Promise.all(
    Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) await visit(next);
    })
  );
  const sorted = (keys: string[]): string[] => keys.sort();
  return {
    total: files.size,
    present,
    downloaded: sorted(downloaded),
    missing: sorted(missing),
    invalid: sorted(invalid),
    failed: failed.sort((left, right) => left.key.localeCompare(right.key)),
    ok:
      failed.length === 0 &&
      missing.length === 0 &&
      (options.check ? invalid.length === 0 : present + downloaded.length === files.size),
  };
}

/**
 * Save Twemoji Mozilla, Noto Emoji, and their notices before serving PDF requests.
 * Reuse the returned resolver across exports. Valid files need no network access.
 * For a read-only deployment, run this at build time and use localEmojiFonts at runtime.
 * @throws Error if the directory cannot be prepared or a download fails verification.
 * @public
 */
export async function prepareEmojiFonts(
  directory: string,
  options: Pick<MirrorFontsOptions, 'fetch'> = {}
): Promise<EmojiFontsResolver> {
  const report = await mirrorFonts({
    directory,
    families: EMOJI_FACES.map((face) => face.family),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  if (!report.ok) {
    const details = report.failed.map(({ key, diagnostic }) => `${key}: ${diagnostic}`);
    throw new Error(`Cannot prepare emoji fonts in ${directory}: ${details.join('; ')}`);
  }
  return localEmojiFonts(directory);
}

/**
 * Load verified emoji files from a mirror without network access. Reuse this resolver across exports.
 * Populate the directory with prepareEmojiFonts during deployment.
 * @public
 */
export function localEmojiFonts(directory: string): EmojiFontsResolver {
  const store = directoryFontStore(directory);
  return emojiFonts({
    source: '',
    fetcher: (async (input: RequestInfo | URL) => {
      // Only a content-addressed key from the resolver can reach the directory store.
      const key = String(input).slice(1);
      const face = EMOJI_FACES.find((entry) => entry.key === key);
      if (!face) return new Response(null, { status: 404 });
      const file = await store.open!(key);
      if (!file) return new Response(null, { status: 404 });
      if (file.byteLength !== face.byteLength) {
        await file.body.cancel();
        return new Response(null);
      }
      return new Response(file.body);
    }) as typeof fetch,
  });
}
