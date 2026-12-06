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

import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  catalogFiles,
  download,
  isFile,
  isFontKey,
  type FontStore,
  type UpstreamFile,
} from './upstream.ts';

export type { FontStore } from './upstream.ts';
export type { GoogleFontFile } from '../google-files.ts';

/**
 * A {@link FontStore} over one directory. Each file is `<directory>/<key>`.
 *
 * The store joins only a key that matches the catalog key shape, so a request path can never
 * leave the directory. `put` writes a temporary file and renames it, so a reader never sees
 * a partial file. The directory is created on the first `put`.
 *
 * @public
 */
export function directoryFontStore(directory: string): FontStore {
  const pathOf = (key: string): string | undefined =>
    isFontKey(key) ? join(directory, key) : undefined;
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
      await writeAtomically(path, bytes);
    },
    async delete(key) {
      const path = pathOf(key);
      if (path) await rm(path, { force: true });
    },
  };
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
  /** Only these families, by serving name (`Carlito`). Omitted, the whole catalog. */
  readonly families?: readonly string[];
  /** Include the four Chinese, Japanese, and Korean faces (23.6 MB). Defaults to `false`. */
  readonly cjk?: boolean;
  /** Downloads at once. Defaults to 4. */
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
  /** Files that could not be downloaded, with the cause. */
  readonly failed: readonly { readonly key: string; readonly diagnostic: string }[];
  /** `true` when the mirror holds every file, each valid. */
  readonly ok: boolean;
}

/** One download may take this long. The largest file is 8.5 MB. */
const DOWNLOAD_TIMEOUT_MS = 120_000;

/**
 * Fill `directory` with the pinned catalog files, each named by its key.
 *
 * The call is idempotent: a valid file stays, an invalid one is downloaded again, and each
 * write is atomic. Every download is checked against its size and SHA-256 digest before it is
 * written. With `check`, nothing is downloaded and the report lists what is wrong.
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
  const files = catalogFiles(options);
  const store = directoryFontStore(options.directory);
  const fetcher = options.fetch ?? fetch;
  const concurrency = Math.max(1, Math.min(16, Math.floor(options.concurrency ?? 4)));
  const downloaded: string[] = [];
  const missing: string[] = [];
  const invalid: string[] = [];
  const failed: { key: string; diagnostic: string }[] = [];
  let present = 0;

  const visit = async ([key, entry]: readonly [string, UpstreamFile]): Promise<void> => {
    const bytes = await store.get(key);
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
      failed.push({ key, diagnostic: error instanceof Error ? error.message : String(error) });
    }
  };

  const queue = [...files];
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
