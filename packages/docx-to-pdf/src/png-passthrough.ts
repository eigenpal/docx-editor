/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A PNG without an alpha channel and with samples of at most 8 bits as a PDF image, without
// decoding it. PNG image data is a zlib stream of filtered scanlines, which a PDF Flate filter
// with PNG predictors reads as it is.
//
// A palette PNG keeps its palette as an `Indexed` colour space, and a palette tRNS chunk becomes
// a soft mask. A grey or RGB colour key becomes a colour key mask (`/Mask`), which compares the
// samples themselves. The image data is always inflated once to check it (`png-chunks.ts`), so
// a corrupt stream never reaches the PDF. Only the bytes of the stream the inflate used go into
// the PDF; a stream that is not sound as it is gets compressed again from the checked rows.
import { promisify } from 'node:util';
import { deflate } from 'node:zlib';
import {
  PDFDocument,
  PDFHexString,
  PDFImage,
  PngEmbedder,
  type PDFContext,
  type PDFRef,
} from 'pdf-lib';
import { deinterlace, readValidPng, unfilter, type ValidPng } from './png-chunks.ts';
import { PngPace } from './png-pace.ts';

export { readPngChunks, type PngChunks } from './png-chunks.ts';

const deflateData = promisify(deflate);

/**
 * The colour key mask of a grey or RGB picture: a range of one sample value for each
 * component. Null without a key, or when a key value does not fit the bit depth: no sample can
 * then match it, so no pixel is transparent.
 */
function colourKeyMask(png: ValidPng): number[] | null {
  if (!png.trns || (png.colourType !== 0 && png.colourType !== 2)) return null;
  const range: number[] = [];
  const top = (1 << png.depth) - 1;
  for (let at = 0; at < png.trns.length; at += 2) {
    const value = (png.trns[at]! << 8) | png.trns[at + 1]!;
    if (value > top) return null;
    range.push(value, value);
  }
  return range;
}

/**
 * The 8-bit alpha of each pixel of a palette PNG with a tRNS chunk: the entry for its index,
 * or opaque past the end of the chunk. Null when every pixel is opaque. Unfilters `png.rows`.
 */
async function paletteAlpha(png: ValidPng, pace: PngPace): Promise<Uint8Array | null> {
  const { width, height, depth, rows } = png;
  const trns = png.trns!;
  // One entry for each sample value.
  const table = new Uint8Array(1 << depth).fill(255);
  table.set(trns.subarray(0, table.length));
  if (table.every((value) => value === 255)) return null;
  const stride = Math.ceil((width * depth) / 8);
  await unfilter(rows, height, stride, 1, pace);
  const alpha = new Uint8Array(width * height);
  const mask = (1 << depth) - 1;
  let opaque = true;
  let pixel = 0;
  for (let row = 0; row < height; row += 1) {
    const start = row * (stride + 1) + 1;
    for (let column = 0, bit = 0; column < width; column += 1, bit += depth) {
      const value = table[(rows[start + (bit >> 3)]! >> (8 - depth - (bit & 7))) & mask]!;
      if (value !== 255) opaque = false;
      alpha[pixel++] = value;
    }
    if (pace.due(width)) await pace.pause();
  }
  return opaque ? null : alpha;
}

/** The checked PNG, without interlacing. */
export async function flatPng(input: Uint8Array | ValidPng, pace: PngPace): Promise<ValidPng> {
  const png = 'rows' in input ? input : await readValidPng(input, pace);
  return png.interlaced ? deinterlace(png, pace) : png;
}

/**
 * The PNG embedded in `doc` as a PDF image whose data is the PNG's compressed scanlines, or
 * null when the PNG has an alpha channel or 16-bit samples. A palette's transparency becomes a
 * soft mask, and a grey or RGB colour key a colour key mask. Throws `PngDataError` when the PNG
 * is not sound.
 */
export async function embedPlainPng(
  doc: PDFDocument,
  input: Uint8Array | ValidPng,
  pace: PngPace = new PngPace()
): Promise<PDFImage | null> {
  const png = await flatPng(input, pace);
  const { width, height, depth, colourType } = png;
  if (depth > 8 || colourType === 4 || colourType === 6) return null;
  const colours = colourType === 2 ? 3 : 1;
  // The scanlines are compressed before the alpha pass unfilters them.
  const data = png.data ?? (await deflateData(png.rows));
  let palette: Uint8Array | undefined;
  if (colourType === 3) {
    // One entry for each sample value. A sample past the PNG's palette is black.
    palette = new Uint8Array(3 * (1 << depth));
    palette.set(png.palette!.subarray(0, Math.min(palette.length, png.palette!.length)));
  }
  const alpha = colourType === 3 && png.trns ? await paletteAlpha(png, pace) : null;
  const alphaData = alpha ? await deflateData(alpha) : null;
  const key = colourKeyMask(png);
  const image = { Type: 'XObject', Subtype: 'Image', Width: width, Height: height };
  return embedPngStreams(doc, width, height, (context) => {
    const mask = alphaData
      ? context.register(
          context.stream(alphaData, {
            ...image,
            BitsPerComponent: 8,
            ColorSpace: 'DeviceGray',
            Decode: [0, 1],
            Filter: 'FlateDecode',
          })
        )
      : undefined;
    return context.stream(data, {
      ...image,
      BitsPerComponent: depth,
      ColorSpace: palette
        ? [
            'Indexed',
            'DeviceRGB',
            palette.length / 3 - 1,
            PDFHexString.of(Buffer.from(palette).toString('hex')),
          ]
        : colours === 1
          ? 'DeviceGray'
          : 'DeviceRGB',
      ...(mask ? { SMask: mask } : {}),
      ...(key ? { Mask: key } : {}),
      Filter: 'FlateDecode',
      DecodeParms: { Predictor: 15, Colors: colours, BitsPerComponent: depth, Columns: width },
    });
  });
}

/** An image whose object is the stream `build` returns. `build` registers any stream it needs. */
export async function embedPngStreams(
  doc: PDFDocument,
  width: number,
  height: number,
  build: (context: PDFContext) => ReturnType<PDFContext['stream']>
): Promise<PDFImage> {
  // The image API accepts only its own embedder class; this one keeps that prototype and
  // writes the stream itself.
  const embedder = Object.assign(Object.create(PngEmbedder.prototype) as object, {
    width,
    height,
    async embedIntoContext(context: PDFContext, ref?: PDFRef): Promise<PDFRef> {
      const stream = build(context);
      if (ref) {
        context.assign(ref, stream);
        return ref;
      }
      return context.register(stream);
    },
  });
  const image = PDFImage.of(
    doc.context.nextRef(),
    doc,
    embedder as unknown as Parameters<typeof PDFImage.of>[2]
  );
  await image.embed();
  return image;
}
