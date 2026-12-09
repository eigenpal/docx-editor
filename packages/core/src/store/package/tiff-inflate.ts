// Bounded inflate for deflate-compressed TIFF strips and tiles.
//
// The TIFF decoder inflates each deflate strip (compression 8 and 32946) in one call with no
// output limit, and only then checks that the result fits the strip's target buffer. A strip of
// a few megabytes can inflate to gigabytes first. `boundDeflateStrips` replaces that one branch
// with a streaming inflate that writes straight into the target and stops at its end. Output
// past the end is dropped, so a last strip padded to full height still decodes.

import { Inflate } from 'fflate';

/** The decoder's per-strip decompressor, with the arguments this reads. */
export type TiffStripDecompressor = (
  img: unknown,
  ifds: unknown,
  data: Uint8Array,
  offset: number,
  length: number,
  compression: number,
  target: Uint8Array,
  targetOffset: number,
  ...rest: unknown[]
) => void;

/** The decoder namespace that holds the per-strip decompressor. */
export interface TiffDecodeNamespace {
  _decompress: TiffStripDecompressor;
}

/** Compressed input fed per step, so one step inflates at most about 4 MiB (ratio 1032:1). */
const INPUT_SLICE = 4096;
/** fflate's error code for a stream that ends early. */
const UNEXPECTED_EOF = 0;

const bounded = new WeakSet<TiffDecodeNamespace>();

/** The decoder's own Panasonic raw test: Make (t271) "Panasonic" with tag 45 equal to 6. */
function isPanasonicRaw(img: unknown): boolean {
  const directory = img as Record<string, unknown[] | undefined> | null;
  return directory?.['t271']?.[0] === 'Panasonic' && directory?.['t45']?.[0] === 6;
}

/**
 * Inflate the zlib stream of one strip into `target` from `targetOffset`. The 2-byte zlib
 * header and 4-byte checksum are skipped, as the decoder does. Inflation stops at the end of
 * `target`, so no strip inflates more than its room plus one step. A stream that ends early
 * keeps the rows it produced, as the decoder's own inflate does.
 */
export function inflateStripInto(
  data: Uint8Array,
  offset: number,
  length: number,
  target: Uint8Array,
  targetOffset: number
): void {
  const start = offset + 2;
  const end = Math.min(data.length, offset + length - 4);
  const room = target.length - targetOffset;
  let written = 0;
  let full = room <= 0;
  const inflater = new Inflate((chunk) => {
    if (full) return;
    const fits = Math.min(chunk.length, room - written);
    target.set(fits === chunk.length ? chunk : chunk.subarray(0, fits), targetOffset + written);
    written += fits;
    full = written >= room;
  });
  try {
    for (let at = start; at < end && !full; at += INPUT_SLICE) {
      const next = Math.min(at + INPUT_SLICE, end);
      inflater.push(data.subarray(at, next), next === end);
    }
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code !== UNEXPECTED_EOF) throw error;
  }
}

/**
 * Route the decoder's deflate strips through {@link inflateStripInto}. Other compressions keep
 * the decoder's own path. Idempotent per decoder namespace.
 */
export function boundDeflateStrips(namespace: TiffDecodeNamespace): void {
  if (bounded.has(namespace)) return;
  bounded.add(namespace);
  const original = namespace._decompress;
  namespace._decompress = function boundedDecompress(
    this: unknown,
    ...args: Parameters<TiffStripDecompressor>
  ): void {
    const [img, , data, offset, length, compression, target, targetOffset] = args;
    // The decoder switches a Panasonic raw directory to its own decompressor before it reads
    // the compression value; leave that case and every non-deflate strip to the decoder.
    if ((compression !== 8 && compression !== 32946) || isPanasonicRaw(img)) {
      Reflect.apply(original, this, args);
      return;
    }
    inflateStripInto(data, offset, length, target, targetOffset);
    // The decoder's post-processing (byte order, predictor) runs in the same function after the
    // inflate. Run it by decompressing nothing: compression 1 with zero length copies no bytes.
    const postProcess = args.slice() as Parameters<TiffStripDecompressor>;
    postProcess[4] = 0;
    postProcess[5] = 1;
    Reflect.apply(original, this, postProcess);
  };
}
