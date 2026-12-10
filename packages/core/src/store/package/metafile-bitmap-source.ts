// Keep a metafile bitmap record's source rectangle inside its bitmap, before a converter draws it.
//
// EMF and WMF bitmap records (MS-EMF, MS-WMF) name a source rectangle in a device-independent
// bitmap and draw it onto a destination. A rectangle that reaches past the bitmap has no pixels
// there, and the converter paints that part black or smears an edge column across it. A picture
// never shows pixels outside its bitmap, so the rectangle is clamped here, in a copy of the bytes:
//
// - The EMF records `EMR_STRETCHDIBITS`, `EMR_STRETCHBLT`, and `EMR_ALPHABLEND` stretch the part
//   inside the bitmap over the whole destination: a 300-column source of a 297-column bitmap
//   fills the destination with the 297 columns. Only the source rectangle changes.
// - The WMF records `META_STRETCHDIB` and `META_DIBSTRETCHBLT` keep the scale and leave the part
//   outside the bitmap blank. The destination shrinks with the source, toward the edges that the
//   remaining pixels draw on. `META_STRETCHDIB` counts the source rows of a bottom-up bitmap
//   from the bottom, so rows above the bitmap blank the start of the destination;
//   `META_DIBSTRETCHBLT` counts them from the top.
//
// Records whose behavior is not established are left alone: `EMR_BITBLT` has no source size to
// clamp, and `EMR_SETDIBITSTODEVICE` and `EMR_TRANSPARENTBLT` are not covered.
//
// The picture stays a picture (`a:blip`, ECMA-376 Part 1 §20.1.8.13) that fills its frame
// (`a:stretch`, §20.1.8.56). Every value is attacker-controlled: each walk is bounded by a
// record count and the byte length, and a record whose sizes do not fit is left as it is.

const EMR_HEADER = 1;
const EMR_EOF = 14;
const EMR_STRETCHBLT = 77;
const EMR_STRETCHDIBITS = 81;
const EMR_ALPHABLEND = 114;
const EMF_SIGNATURE = 0x464d4520;
const WMF_PLACEABLE_KEY = 0x9ac6cdd7;
const WMF_PLACEABLE_SIZE = 22;
const WMF_HEADER_SIZE = 18;
const META_EOF = 0x0000;
const META_DIBSTRETCHBLT = 0x0b41;
const META_STRETCHDIB = 0x0f43;
/** Records a walk visits; the converter has its own, larger bound. */
const MAX_RECORDS = 200_000;
/** `BITMAPCOREHEADER` size; every other bitmap header starts like `BITMAPINFOHEADER`. */
const CORE_HEADER = 12;
const INFO_HEADER = 40;

/** Byte offsets of one EMF record layout, from the record start. */
interface EmfLayout {
  readonly fixed: number;
  readonly xSrc: number;
  readonly ySrc: number;
  readonly cxSrc: number;
  readonly cySrc: number;
  readonly offBmi: number;
  readonly cbBmi: number;
  /** The source world transform; the record is clamped only when it is the identity. */
  readonly xform?: number;
}

const EMF_LAYOUTS: ReadonlyMap<number, EmfLayout> = new Map([
  [
    EMR_STRETCHDIBITS,
    { fixed: 80, xSrc: 32, ySrc: 36, cxSrc: 40, cySrc: 44, offBmi: 48, cbBmi: 52 },
  ],
  [
    EMR_STRETCHBLT,
    { fixed: 108, xSrc: 44, ySrc: 48, cxSrc: 100, cySrc: 104, offBmi: 84, cbBmi: 88, xform: 52 },
  ],
  [
    EMR_ALPHABLEND,
    { fixed: 108, xSrc: 44, ySrc: 48, cxSrc: 100, cySrc: 104, offBmi: 84, cbBmi: 88, xform: 52 },
  ],
]);

/** Byte offsets of one WMF record layout (16-bit fields), from the record start. */
interface WmfLayout {
  readonly srcHeight: number;
  readonly srcWidth: number;
  readonly ySrc: number;
  readonly xSrc: number;
  readonly destHeight: number;
  readonly destWidth: number;
  readonly yDest: number;
  readonly xDest: number;
  readonly dib: number;
  /** Whether source rows of a bottom-up bitmap count from its bottom edge. */
  readonly bottomUpRows: boolean;
}

const WMF_LAYOUTS: ReadonlyMap<number, WmfLayout> = new Map([
  [
    META_STRETCHDIB,
    {
      srcHeight: 12,
      srcWidth: 14,
      ySrc: 16,
      xSrc: 18,
      destHeight: 20,
      destWidth: 22,
      yDest: 24,
      xDest: 26,
      dib: 28,
      bottomUpRows: true,
    },
  ],
  [
    META_DIBSTRETCHBLT,
    {
      srcHeight: 10,
      srcWidth: 12,
      ySrc: 14,
      xSrc: 16,
      destHeight: 18,
      destWidth: 20,
      yDest: 22,
      xDest: 24,
      dib: 26,
      bottomUpRows: false,
    },
  ],
]);

/** One axis of a source rectangle clamped to `0..extent`, or null when it needs no change. */
function clampAxis(start: number, length: number, extent: number): [number, number] | null {
  if (!(length > 0) || !(extent > 0)) return null;
  const from = Math.max(0, start);
  const to = Math.min(extent, start + length);
  // Nothing of the bitmap is inside: leave the record to the converter.
  if (to <= from) return null;
  return from === start && to - from === length ? null : [from, to - from];
}

/** The bitmap's width, height, and row order, from the header at `offset`, or null. */
function bitmapExtent(
  view: DataView,
  offset: number,
  end: number
): { readonly width: number; readonly height: number; readonly bottomUp: boolean } | null {
  if (offset + 4 > end) return null;
  const headerSize = view.getUint32(offset, true);
  if (headerSize === CORE_HEADER) {
    if (offset + CORE_HEADER > end) return null;
    return {
      width: view.getUint16(offset + 4, true),
      height: view.getUint16(offset + 6, true),
      bottomUp: true,
    };
  }
  if (headerSize < INFO_HEADER || offset + INFO_HEADER > end) return null;
  // A negative height marks a top-down bitmap; the extent is the same.
  const height = view.getInt32(offset + 8, true);
  return { width: view.getInt32(offset + 4, true), height: Math.abs(height), bottomUp: height > 0 };
}

/** Whether the six floats at `offset` are the identity transform. */
function identityTransform(view: DataView, offset: number): boolean {
  const values = [1, 0, 0, 1, 0, 0];
  return values.every((value, index) => view.getFloat32(offset + index * 4, true) === value);
}

/** A copy of `bytes` on the first write, shared by every later write. */
class LazyCopy {
  private copy: DataView | null = null;
  constructor(private readonly bytes: Uint8Array) {}
  view(): DataView {
    if (!this.copy) {
      const out = this.bytes.slice();
      this.copy = new DataView(out.buffer, out.byteOffset, out.byteLength);
    }
    return this.copy;
  }
  result(): Uint8Array {
    return this.copy
      ? new Uint8Array(this.copy.buffer, this.copy.byteOffset, this.copy.byteLength)
      : this.bytes;
  }
}

function clampEmf(view: DataView, copy: LazyCopy): void {
  let offset = 0;
  for (let records = 0; records < MAX_RECORDS && offset + 8 <= view.byteLength; records++) {
    const type = view.getUint32(offset, true);
    const size = view.getUint32(offset + 4, true);
    if (size < 8 || size % 4 !== 0 || offset + size > view.byteLength) break;
    const layout = EMF_LAYOUTS.get(type);
    if (layout && size >= layout.fixed) clampEmfRecord(view, copy, offset, size, layout);
    if (type === EMR_EOF) break;
    offset += size;
  }
}

function clampEmfRecord(
  view: DataView,
  copy: LazyCopy,
  offset: number,
  size: number,
  layout: EmfLayout
): void {
  if (layout.xform !== undefined && !identityTransform(view, offset + layout.xform)) return;
  const offBmi = view.getUint32(offset + layout.offBmi, true);
  if (offBmi < layout.fixed || view.getUint32(offset + layout.cbBmi, true) === 0) return;
  const bitmap = bitmapExtent(view, offset + offBmi, offset + size);
  if (!bitmap) return;
  const x = clampAxis(
    view.getInt32(offset + layout.xSrc, true),
    view.getInt32(offset + layout.cxSrc, true),
    bitmap.width
  );
  const y = clampAxis(
    view.getInt32(offset + layout.ySrc, true),
    view.getInt32(offset + layout.cySrc, true),
    bitmap.height
  );
  if (x) {
    copy.view().setInt32(offset + layout.xSrc, x[0], true);
    copy.view().setInt32(offset + layout.cxSrc, x[1], true);
  }
  if (y) {
    copy.view().setInt32(offset + layout.ySrc, y[0], true);
    copy.view().setInt32(offset + layout.cySrc, y[1], true);
  }
}

/**
 * The destination interval that the clamped source `[from, from + kept)` of `[start, start +
 * length)` draws on, as `[destStart, destLength]` in 16-bit logical units, or null. With `flip`,
 * the source's far end lands at the destination start (a bottom-up bitmap's top rows).
 */
function shrinkDestination(
  dest: number,
  destLength: number,
  start: number,
  length: number,
  from: number,
  kept: number,
  flip: boolean
): [number, number] | null {
  const lead = flip ? start + length - (from + kept) : from - start;
  const newStart = Math.round(dest + (destLength * lead) / length);
  const newLength = Math.round((destLength * kept) / length);
  const fits = (value: number) => value >= -0x8000 && value <= 0x7fff;
  return newLength !== 0 && fits(newStart) && fits(newLength) ? [newStart, newLength] : null;
}

function clampWmfRecord(
  view: DataView,
  copy: LazyCopy,
  offset: number,
  size: number,
  layout: WmfLayout
): void {
  if (size <= layout.dib) return;
  const bitmap = bitmapExtent(view, offset + layout.dib, offset + size);
  if (!bitmap) return;
  const read = (field: number) => view.getInt16(offset + field, true);
  const axes = [
    { src: layout.xSrc, len: layout.srcWidth, dest: layout.xDest, destLen: layout.destWidth },
    { src: layout.ySrc, len: layout.srcHeight, dest: layout.yDest, destLen: layout.destHeight },
  ] as const;
  const plans = axes.map((axis, index) => {
    const start = read(axis.src);
    const length = read(axis.len);
    const clamped = clampAxis(start, length, index === 0 ? bitmap.width : bitmap.height);
    if (!clamped) return null;
    const destination = shrinkDestination(
      read(axis.dest),
      read(axis.destLen),
      start,
      length,
      clamped[0],
      clamped[1],
      index === 1 && layout.bottomUpRows && bitmap.bottomUp
    );
    return destination ? { axis, clamped, destination } : null;
  });
  for (const plan of plans) {
    if (!plan) continue;
    const out = copy.view();
    out.setInt16(offset + plan.axis.src, plan.clamped[0], true);
    out.setInt16(offset + plan.axis.len, plan.clamped[1], true);
    out.setInt16(offset + plan.axis.dest, plan.destination[0], true);
    out.setInt16(offset + plan.axis.destLen, plan.destination[1], true);
  }
}

function clampWmf(view: DataView, copy: LazyCopy, headerStart: number): void {
  let offset = headerStart + WMF_HEADER_SIZE;
  for (let records = 0; records < MAX_RECORDS && offset + 6 <= view.byteLength; records++) {
    const size = view.getUint32(offset, true) * 2;
    const fn = view.getUint16(offset + 4, true);
    if (fn === META_EOF || size < 6 || offset + size > view.byteLength) break;
    const layout = WMF_LAYOUTS.get(fn);
    if (layout) clampWmfRecord(view, copy, offset, size, layout);
    offset += size;
  }
}

/**
 * The metafile bytes with each supported bitmap record's source rectangle clamped to its bitmap.
 * Returns the input itself when nothing changes, and a changed copy otherwise. Bytes that are
 * not an EMF or a WMF are returned as they are.
 * @internal
 */
export function clampMetafileBitmapSources(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength < WMF_HEADER_SIZE + 6) return bytes;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const copy = new LazyCopy(bytes);
  if (
    bytes.byteLength >= 88 &&
    view.getUint32(0, true) === EMR_HEADER &&
    view.getUint32(40, true) === EMF_SIGNATURE
  ) {
    clampEmf(view, copy);
    return copy.result();
  }
  const headerStart = view.getUint32(0, true) === WMF_PLACEABLE_KEY ? WMF_PLACEABLE_SIZE : 0;
  if (headerStart + WMF_HEADER_SIZE > bytes.byteLength) return bytes;
  const type = view.getUint16(headerStart, true);
  const headerWords = view.getUint16(headerStart + 2, true);
  if ((type === 1 || type === 2) && headerWords === WMF_HEADER_SIZE / 2) {
    clampWmf(view, copy, headerStart);
  }
  return copy.result();
}
