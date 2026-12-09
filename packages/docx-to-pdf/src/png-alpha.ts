/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A PNG with an alpha channel or 16-bit samples as a PDF image and its soft mask, and the one
// entry point that embeds any PNG.
//
// A PDF image keeps colour and alpha in separate streams, so these samples are decoded and
// split. A 16-bit sample keeps its high byte. A 16-bit colour key compares the whole sample, so
// it becomes a soft mask built from the full samples before they are reduced. The runtime's
// zlib compresses off the main thread, and the loops over the samples pause after each slice.
import { promisify } from 'node:util';
import { deflate } from 'node:zlib';
import type { PDFDocument, PDFImage } from 'pdf-lib';
import { PngDataError, readValidPng, unfilter, type ValidPng } from './png-chunks.ts';
import { PngPace, type PngYield } from './png-pace.ts';
import { embedPlainPng, embedPngStreams, flatPng } from './png-passthrough.ts';

export { PngDataError };
export type { PngYield };

const deflateData = promisify(deflate);

/**
 * The full 16-bit colour key of a grey or RGB picture with 16-bit samples, one value for each
 * component; null without one.
 */
function wideColourKey(png: ValidPng): number[] | null {
  if (png.depth !== 16 || !png.trns || (png.colourType !== 0 && png.colourType !== 2)) return null;
  const key: number[] = [];
  for (let at = 0; at < png.trns.length; at += 2)
    key.push((png.trns[at]! << 8) | png.trns[at + 1]!);
  return key;
}

/**
 * Unfilter the scanlines and reduce them in place to 8-bit colour samples without filter
 * bytes. Returns the colour samples, a view of `png.rows`, and the alpha of each pixel from the
 * alpha channel or the colour key, or null when every pixel is opaque.
 */
async function splitSamples(
  png: ValidPng,
  colours: number,
  alphaChannel: boolean,
  key: readonly number[] | null,
  pace: PngPace
): Promise<{ colour: Uint8Array; alpha: Uint8Array | null }> {
  const { width, height, rows } = png;
  const sampleBytes = png.depth >> 3;
  const pixelBytes = (colours + (alphaChannel ? 1 : 0)) * sampleBytes;
  const stride = width * pixelBytes;
  await unfilter(rows, height, stride, pixelBytes, pace);
  const pixels = width * height;
  const alpha = alphaChannel || key ? new Uint8Array(pixels) : null;
  let opaque = true;
  // The output never passes the input: `to` stays at or before `from`, and each pixel is read
  // whole before its samples are written.
  let to = 0;
  let pixel = 0;
  for (let row = 0; row < height; row += 1) {
    let from = row * (stride + 1) + 1;
    for (let column = 0; column < width; column += 1, pixel += 1) {
      let value = 255;
      if (key) {
        let match = true;
        for (let channel = 0; channel < colours; channel += 1) {
          const at = from + channel * 2;
          if (((rows[at]! << 8) | rows[at + 1]!) !== key[channel]) match = false;
        }
        if (match) value = 0;
      }
      for (let channel = 0; channel < colours; channel += 1)
        rows[to++] = rows[from + channel * sampleBytes]!;
      if (alphaChannel) value = rows[from + colours * sampleBytes]!;
      from += pixelBytes;
      if (alpha) {
        alpha[pixel] = value;
        if (value !== 255) opaque = false;
      }
    }
    if (pace.due(stride + 1)) await pace.pause();
  }
  return { colour: rows.subarray(0, pixels * colours), alpha: opaque ? null : alpha };
}

/**
 * The PNG embedded in `doc` from its decoded samples, with its alpha as a soft mask, or null
 * when the PNG has neither an alpha channel nor 16-bit samples. A fully opaque picture gets no
 * mask. Throws `PngDataError` when the PNG is not sound.
 */
export async function embedAlphaPng(
  doc: PDFDocument,
  input: Uint8Array | ValidPng,
  pace: PngPace = new PngPace()
): Promise<PDFImage | null> {
  const png = await flatPng(input, pace);
  const alphaChannel = png.colourType === 4 || png.colourType === 6;
  if (!alphaChannel && png.depth !== 16) return null;
  const { width, height } = png;
  const colours = png.colourType === 2 || png.colourType === 6 ? 3 : 1;
  const { colour, alpha } = await splitSamples(
    png,
    colours,
    alphaChannel,
    wideColourKey(png),
    pace
  );
  const [colourData, alphaData] = await Promise.all([
    deflateData(colour),
    alpha ? deflateData(alpha) : null,
  ]);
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
    return context.stream(colourData, {
      ...image,
      BitsPerComponent: 8,
      ColorSpace: colours === 3 ? 'DeviceRGB' : 'DeviceGray',
      ...(mask ? { SMask: mask } : {}),
      Filter: 'FlateDecode',
    });
  });
}

/**
 * Embed a PNG by the cheapest path that paints its pixels. The image data is checked first;
 * throws `PngDataError` when it is not sound. `pause` gives the event loop a turn between
 * slices of the work; it can throw to stop the work.
 */
export async function embedPng(
  doc: PDFDocument,
  bytes: Uint8Array,
  pause?: PngYield
): Promise<PDFImage> {
  const pace = new PngPace(pause);
  const png = await flatPng(await readValidPng(bytes, pace), pace);
  const image =
    png.depth === 16 || png.colourType === 4 || png.colourType === 6
      ? await embedAlphaPng(doc, png, pace)
      : await embedPlainPng(doc, png, pace);
  // Every colour type and bit depth has a path above.
  if (!image) throw new PngDataError('no path for this picture');
  return image;
}
