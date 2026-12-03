// Pictures an editor keeps across loads of its documents.
//
// A host that applies a server result by loading the changed bytes opens a new package each
// time, and every picture went back to the pending placeholder until it decoded again, then
// repainted from a new `blob:` URL the browser had to decode once more. The editor keeps two
// things for its lifetime instead, both keyed by the picture's content:
//
// - one decode port per window, so the decodes it finished stay known
//   (`peekImageResource`), and a picture loaded again is ready in the first layout;
// - one `blob:` URL per picture, shared by every surface that paints it, so the browser
//   reuses the image it already decoded. A URL no surface uses is revoked after a short grace
//   period, long enough for the next load to take it over.

import type { ImageDecodePort } from '../store/package/image-resources.ts';
import {
  createHeadlessImageDecodePort,
  tryCreateBrowserImageDecodePort,
} from './browser-image-decode-port.ts';

/** How long a picture URL no surface paints stays alive for the next load to reuse. */
const UNUSED_URL_GRACE_MS = 10_000;

/** One `blob:` URL per picture content, counted by the surfaces that paint it. @internal */
export interface SharedPictureUrls {
  /** The URL for `key`, minted by `mint` only when no live URL exists. */
  acquire(key: string, mint: () => string): string;
  /** One painter stops using `url`. Revoked after the grace period when no painter is left. */
  release(url: string): void;
}

/** @internal */
export interface EditorPictureCache {
  /** The editor's decode port for pictures painted in `document`'s window. */
  decodePort(document: Document): ImageDecodePort;
  readonly urls: SharedPictureUrls;
}

/** @internal */
export function createEditorPictureCache(
  revoke: (url: string) => void = (url) => URL.revokeObjectURL(url),
  graceMs = UNUSED_URL_GRACE_MS
): EditorPictureCache {
  const ports = new WeakMap<Document, ImageDecodePort>();
  const byKey = new Map<
    string,
    { url: string; refs: number; idle?: ReturnType<typeof globalThis.setTimeout> }
  >();
  const keyByUrl = new Map<string, string>();
  return {
    decodePort(document) {
      let port = ports.get(document);
      if (!port) {
        port = tryCreateBrowserImageDecodePort(document) ?? createHeadlessImageDecodePort();
        ports.set(document, port);
      }
      return port;
    },
    urls: {
      acquire(key, mint) {
        const entry = byKey.get(key);
        if (entry) {
          entry.refs += 1;
          if (entry.idle !== undefined) globalThis.clearTimeout(entry.idle);
          delete entry.idle;
          return entry.url;
        }
        const url = mint();
        byKey.set(key, { url, refs: 1 });
        keyByUrl.set(url, key);
        return url;
      },
      release(url) {
        const key = keyByUrl.get(url);
        const entry = key === undefined ? undefined : byKey.get(key);
        if (!entry || key === undefined) return revoke(url);
        entry.refs -= 1;
        if (entry.refs > 0) return;
        // Any window's timer will do: revoking a `blob:` URL is not tied to the window that
        // painted it, and the editor may already have left that window.
        entry.idle = globalThis.setTimeout(() => {
          if (byKey.get(key) !== entry || entry.refs > 0) return;
          byKey.delete(key);
          keyByUrl.delete(url);
          revoke(url);
        }, graceMs);
      },
    },
  };
}
