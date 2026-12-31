// Where one packaged asset loads from, and what its bytes must be.

import { packagedAssetRootOverride } from './asset-root.ts';
import type { FontFile } from './byte-cache.ts';
import { FONT_ASSET_URLS, type FontAssetManifestEntry } from './manifest.generated.ts';
import { joinSourceUrl } from './source-url.ts';

/** The directory that `DOCX_EDITOR_FONT_ASSET_ROOT` names, read once when the module loads. */
export const relocatedAssetRoot = packagedAssetRootOverride();

/**
 * Bundler-visible asset location for one packaged face.
 *
 * The return type is `URL | string` because bundlers disagree, and the disagreement is
 * not observable from this file. Node, Bun, and Vite leave the `new URL(literal,
 * import.meta.url)` expression as a real `URL`. webpack and Turbopack replace the whole
 * expression with a bare path STRING for the asset they emitted, such as
 * `/_next/static/media/Caladea-Bold.d6e01b80.ttf`. Anything that needs a `URL` here has
 * to cope with both; see `FONT_ASSET_ROOT` in `index.ts`.
 */
export const assetUrl = (file: string): URL | string =>
  relocatedAssetRoot === undefined ? FONT_ASSET_URLS[file]! : new URL(file, relocatedAssetRoot);

/** The `source` option as a base URL, checked before any request. */
export function packagedSource(source: string | URL | undefined): string | undefined {
  if (source === undefined) return undefined;
  const base = String(source);
  if (base === '') throw new TypeError('packaged fonts: `source` needs a URL or a path.');
  return base;
}

/** The fetch record of one packaged asset: its URL under `base` or in the build, size, and digest. */
export const packagedFile = (
  { file, byteLength, hash }: FontAssetManifestEntry,
  base: string | undefined
): FontFile => ({
  url: base === undefined ? assetUrl(file) : joinSourceUrl(base, file),
  byteLength,
  hash,
  source: 'packaged',
});
