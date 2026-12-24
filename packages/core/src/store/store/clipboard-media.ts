// Which image bytes of a clipboard fragment the paste admits. The fragment names its own
// content types, so the signature decides.

import { standardImageType } from '../package/content-types.ts';
import { validateEmbeddedImageBytes } from '../package/drawing-package-edit.ts';
import { sniffImageMime, type SupportedImageMime } from '../package/image-resources.ts';

const SUPPORTED_RASTER_MIMES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/bmp',
  'image/webp',
]);

/** Aliases OPC files legitimately declare for the same signature class. */
const DECLARED_MIME_ALIASES: Readonly<Record<string, string>> = {
  'image/jpg': 'image/jpeg',
  'image/x-ms-bmp': 'image/bmp',
  'image/x-bmp': 'image/bmp',
};

/**
 * The content type fragment media is admitted under, or null to drop it.
 *
 * Signature over claim: the sniffed mime must agree with the declared class, and a
 * supported raster must additionally pass the same header + dimension gate the
 * insert-image lane applies (`validateEmbeddedImageBytes`). Vector and preserved formats
 * (SVG, TIFF, EMF, WMF) travel signature-checked; the paint lane re-validates and renders
 * them inert.
 */
export function admittedMediaMime(bytes: Uint8Array, declaredType: string): string | null {
  const sniffed = sniffImageMime(bytes);
  if (sniffed === 'unknown') return null;
  const declared = standardImageType(declaredType);
  const normalizedDeclared = Object.hasOwn(DECLARED_MIME_ALIASES, declared)
    ? DECLARED_MIME_ALIASES[declared]!
    : declared;
  if (normalizedDeclared !== sniffed) return null;
  if (SUPPORTED_RASTER_MIMES.has(sniffed)) {
    if (!validateEmbeddedImageBytes(bytes, sniffed as SupportedImageMime)) return null;
  }
  return sniffed;
}
