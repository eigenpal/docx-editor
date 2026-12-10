/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The font files that exports read from disk, kept for later exports in the same process.
//
// One export reads every face it uses, hashes each face, and opens collections to find a face
// by name. A batch of exports reads the same files again for each document. This cache keeps
// each file's bytes, and what callers derive from them, for as long as the file on disk keeps
// its size and modification time. The bytes are never changed or transferred, so exports
// share them. The total is bounded: the least recently used files leave first.

import { open, stat } from 'node:fs/promises';
import type { URL as NodeURL } from 'node:url';

/** The largest font file an export reads. */
export const MAX_FONT_FILE_BYTES = 32 * 1024 * 1024;
/** The font bytes the cache keeps across exports. */
const DEFAULT_CACHE_BYTES = 128 * 1024 * 1024;

/** One file's bytes, and values derived from them, keyed by what the caller derived. */
export interface CachedFontFile {
  readonly bytes: Uint8Array;
  /** Derived values; they live and leave with the file. */
  readonly derived: Map<string, unknown>;
}

interface Entry {
  readonly stamp: string;
  readonly file: CachedFontFile;
}

/** A bounded cache of font files by path. */
export interface FontFileCache {
  read(path: string | NodeURL, signal?: AbortSignal): Promise<CachedFontFile>;
  /** Bytes the cache holds now. */
  readonly size: number;
  clear(): void;
}

async function readBytes(path: string | NodeURL, signal?: AbortSignal): Promise<Uint8Array> {
  const handle = await open(path, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error('Expected a local font file');
    const { size } = info;
    if (size > MAX_FONT_FILE_BYTES) throw new RangeError('Local font exceeds 32 MiB');
    if (signal?.aborted) throw signal.reason;
    // Read straight into the cached array. Large readFile calls stage chunks before joining them.
    const bytes = new Uint8Array(size);
    let offset = 0;
    while (offset < size) {
      const length = Math.min(size - offset, 512 * 1024);
      const { bytesRead } = await handle.read(bytes, offset, length, offset);
      if (signal?.aborted) throw signal.reason;
      if (bytesRead === 0) throw new Error('Local font changed while reading');
      offset += bytesRead;
    }
    return bytes;
  } finally {
    await handle.close();
  }
}

interface PendingRead {
  readonly stamp: string;
  readonly controller: AbortController;
  readonly result: Promise<CachedFontFile>;
  waiters: number;
}

async function waitForFont(read: PendingRead, signal?: AbortSignal): Promise<CachedFontFile> {
  read.waiters++;
  let abort: (() => void) | undefined;
  try {
    if (!signal) return await read.result;
    if (signal.aborted) throw signal.reason;
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
    });
    return await Promise.race([read.result, cancelled]);
  } finally {
    if (abort) signal?.removeEventListener('abort', abort);
    if (--read.waiters === 0) read.controller.abort();
  }
}

export function createFontFileCache(maxBytes = DEFAULT_CACHE_BYTES): FontFileCache {
  const entries = new Map<string, Entry>();
  const pending = new Map<string, PendingRead>();
  let size = 0;
  let generation = 0;
  const drop = (key: string) => {
    const entry = entries.get(key);
    if (!entry) return;
    entries.delete(key);
    size -= entry.file.bytes.byteLength;
  };
  return {
    async read(path, signal) {
      if (signal?.aborted) throw signal.reason;
      // Check the local size before allocation; the size and time also tell a changed file.
      const started = generation;
      const info = await stat(path);
      if (signal?.aborted) throw signal.reason;
      if (info.size > MAX_FONT_FILE_BYTES) throw new RangeError('Local font exceeds 32 MiB');
      if (started !== generation)
        return { bytes: await readBytes(path, signal), derived: new Map() };
      const key = String(path);
      const stamp = `${info.size}:${info.mtimeMs}`;
      const cached = entries.get(key);
      if (cached?.stamp === stamp) {
        // Most recently used goes last.
        entries.delete(key);
        entries.set(key, cached);
        return cached.file;
      }
      const active = pending.get(key);
      if (active?.stamp === stamp && !active.controller.signal.aborted)
        return waitForFont(active, signal);
      drop(key);
      const controller = new AbortController();
      const result = readBytes(path, controller.signal)
        .then((bytes) => {
          const file: CachedFontFile = { bytes, derived: new Map() };
          if (
            pending.get(key)?.controller === controller &&
            !controller.signal.aborted &&
            bytes.byteLength <= maxBytes
          ) {
            for (const oldest of entries.keys()) {
              if (size + file.bytes.byteLength <= maxBytes) break;
              drop(oldest);
            }
            entries.set(key, { stamp, file });
            size += file.bytes.byteLength;
          }
          return file;
        })
        .finally(() => {
          if (pending.get(key)?.controller === controller) pending.delete(key);
        });
      const read = { stamp, controller, result, waiters: 0 };
      pending.set(key, read);
      return waitForFont(read, signal);
    },
    get size() {
      return size;
    },
    clear() {
      generation++;
      pending.clear();
      entries.clear();
      size = 0;
    },
  };
}

/** The cache every export in this process shares. */
export const fontFiles = createFontFileCache();

/** A value derived from a cached file, computed once per file and `key`. */
export function derivedOnce<T>(file: CachedFontFile, key: string, derive: () => T): T {
  if (file.derived.has(key)) return file.derived.get(key) as T;
  const value = derive();
  file.derived.set(key, value);
  return value;
}
