// The default rasterizer and its decoder load together, only for a metafile
// without a host renderer. Share the store entry with the synchronous editor.
import { convertMetafileToDataUrl } from 'emf-converter';
import type { SupportedImageMime } from '../store/package/image-resources.ts';
import { metafileRasterOptions, clampMetafileBitmapSources } from '../store/index.ts';

export async function convertPlainMetafile(
  bytes: Uint8Array,
  maxEdge: number
): Promise<Readonly<{ bytes: Uint8Array; mime: SupportedImageMime }> | null> {
  // Keep the full converter: its embedded image decoders preserve TIFF and CMYK JPEG content.
  const copy = new Uint8Array(clampMetafileBitmapSources(bytes));
  const buffer = copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength);
  const dataUrl = await convertMetafileToDataUrl(buffer, metafileRasterOptions(maxEdge));
  const prefix = 'data:image/png;base64,';
  if (!dataUrl?.startsWith(prefix)) return null;
  const binary = atob(dataUrl.slice(prefix.length));
  const pngBytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    pngBytes[index] = binary.charCodeAt(index);
  }
  return Object.freeze({ bytes: pngBytes, mime: 'image/png' as const });
}
