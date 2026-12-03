// Browser blob URL minting for ready drawing resources (typed-drawings-and-images task 10).
//
// Bytes stay behind an opaque validated handle — paint consumers never receive raw package bytes.

import type { ValidatedImageBytesHandle } from '../store/package/image-resources.ts';
import type { RenderableImageMime } from '../store/package/image-resources.ts';
import type { PaintImageUrlPort } from '../output/semantic-paint-drawings.ts';
import type { SharedPictureUrls } from './editor-picture-cache.ts';

/** Cache-owned validated-byte lookup; only the URL port factory receives this. */
export interface PaintImageUrlSource {
  readonly mintValidatedBytes: (
    handle: ValidatedImageBytesHandle,
    expectedContentId: string
  ) => Uint8Array | null;
}

/**
 * Mint `blob:` URLs from validated snapshotted bytes, or null when `URL.createObjectURL`
 * is unavailable (headless / test environments without a full browser URL API).
 *
 * With `shared`, a picture whose content another surface of the same editor already paints
 * takes that URL, so a document loaded again shows its pictures without a second decode.
 */
export function createBrowserPaintImageUrlPort(
  source: PaintImageUrlSource,
  shared?: SharedPictureUrls
): PaintImageUrlPort | null {
  if (typeof URL.createObjectURL !== 'function' || typeof URL.revokeObjectURL !== 'function') {
    return null;
  }
  return Object.freeze({
    create(handle: ValidatedImageBytesHandle, mime: RenderableImageMime): string {
      const mint = (): string => mintUrl(source, handle, mime);
      return shared ? shared.acquire(`${handle.contentId}\u0000${mime}`, mint) : mint();
    },
    revoke(url: string): void {
      if (shared) shared.release(url);
      else URL.revokeObjectURL(url);
    },
  });
}

function mintUrl(
  source: PaintImageUrlSource,
  handle: ValidatedImageBytesHandle,
  mime: RenderableImageMime
): string {
  const bytes = source.mintValidatedBytes(handle, handle.contentId);
  if (!bytes) {
    throw new Error(`PaintImageUrlSource: validated bytes unavailable for ${handle.resourceKey}`);
  }
  // Copy into a fresh ArrayBuffer so callers cannot mutate the cache-owned snapshot.
  const copy = new Uint8Array(bytes);
  return URL.createObjectURL(new Blob([copy], { type: mime }));
}

/** Headless no-op port — ready images paint as placeholders, never mint URLs. */
export function createHeadlessPaintImageUrlPort(): null {
  return null;
}
