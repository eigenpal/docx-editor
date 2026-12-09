// Keep an EMF bitmap record's source rectangle inside its bitmap, before a converter draws it.
//
// An `EMR_STRETCHDIBITS` record (MS-EMF) names a source rectangle (`xSrc`, `ySrc`, `cxSrc`,
// `cySrc`) in its device-independent bitmap and stretches it onto the destination. A
// rectangle that reaches past the bitmap has no pixels there. The picture then shows only
// the part inside the bitmap, stretched over the whole destination: a 300-column source of a
// 297-column bitmap fills the destination with the 297 columns. The converter instead paints
// the missing columns black, so a thin black or grey bar runs along the picture's edge.
//
// The rectangle is clamped here, in a copy of the bytes. The picture stays a picture
// (`a:blip`, ECMA-376 Part 1 §20.1.8.13) that fills its frame (`a:stretch`, §20.1.8.56).
// Every value is attacker-controlled: the walk is bounded by the record count and the byte
// length, and a record whose sizes do not fit is left as it is.

const EMR_HEADER = 1;
const EMR_EOF = 14;
const EMR_STRETCHDIBITS = 81;
const EMF_SIGNATURE = 0x464d4520;
/** Records the walk visits; the converter has its own, larger bound. */
const MAX_RECORDS = 200_000;
/** Fixed part of `EMR_STRETCHDIBITS`, before its bitmap header and bits. */
const STRETCHDIBITS_FIXED = 80;
/** `BITMAPCOREHEADER` size; every other bitmap header starts like `BITMAPINFOHEADER`. */
const CORE_HEADER = 12;
const INFO_HEADER = 40;

/** One axis of a source rectangle clamped to `0..extent`, or null when it needs no change. */
function clampAxis(start: number, length: number, extent: number): [number, number] | null {
  if (!(length > 0) || !(extent > 0)) return null;
  const from = Math.max(0, start);
  const to = Math.min(extent, start + length);
  // Nothing of the bitmap is inside: leave the record to the converter.
  if (to <= from) return null;
  return from === start && to - from === length ? null : [from, to - from];
}

/** The bitmap's width and height in pixels, from the header at `offset`, or null. */
function bitmapExtent(view: DataView, offset: number, size: number): [number, number] | null {
  if (offset + 4 > size) return null;
  const headerSize = view.getUint32(offset, true);
  if (headerSize === CORE_HEADER) {
    if (offset + CORE_HEADER > size) return null;
    return [view.getUint16(offset + 4, true), view.getUint16(offset + 6, true)];
  }
  if (headerSize < INFO_HEADER || offset + INFO_HEADER > size) return null;
  // A negative height marks a top-down bitmap; the extent is the same.
  return [view.getInt32(offset + 4, true), Math.abs(view.getInt32(offset + 8, true))];
}

/**
 * The EMF bytes with each `EMR_STRETCHDIBITS` source rectangle clamped to its bitmap. Returns
 * the input itself when nothing changes, and a changed copy otherwise. Bytes that are not an
 * EMF are returned as they are.
 * @internal
 */
export function clampMetafileBitmapSources(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength < 88) return bytes;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== EMR_HEADER || view.getUint32(40, true) !== EMF_SIGNATURE) {
    return bytes;
  }
  let out: Uint8Array | null = null;
  let outView: DataView | null = null;
  let offset = 0;
  for (let records = 0; records < MAX_RECORDS && offset + 8 <= bytes.byteLength; records++) {
    const type = view.getUint32(offset, true);
    const size = view.getUint32(offset + 4, true);
    if (size < 8 || size % 4 !== 0 || offset + size > bytes.byteLength) break;
    if (type === EMR_STRETCHDIBITS && size >= STRETCHDIBITS_FIXED) {
      const offBmi = view.getUint32(offset + 48, true);
      const extent =
        offBmi >= STRETCHDIBITS_FIXED ? bitmapExtent(view, offset + offBmi, offset + size) : null;
      if (extent) {
        const x = clampAxis(
          view.getInt32(offset + 32, true),
          view.getInt32(offset + 40, true),
          extent[0]
        );
        const y = clampAxis(
          view.getInt32(offset + 36, true),
          view.getInt32(offset + 44, true),
          extent[1]
        );
        if (x || y) {
          out ??= bytes.slice();
          outView ??= new DataView(out.buffer, out.byteOffset, out.byteLength);
          if (x) {
            outView.setInt32(offset + 32, x[0], true);
            outView.setInt32(offset + 40, x[1], true);
          }
          if (y) {
            outView.setInt32(offset + 36, y[0], true);
            outView.setInt32(offset + 44, y[1], true);
          }
        }
      }
    }
    if (type === EMR_EOF) break;
    offset += size;
  }
  return out ?? bytes;
}
