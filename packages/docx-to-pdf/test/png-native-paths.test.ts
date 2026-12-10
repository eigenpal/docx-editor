/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// On valid 8-bit pictures without interlacing, the native PNG paths paint the pixels that the
// PDF library's own PNG decoder paints. That decoder is only a second reference here; the
// sources never use it. `png-ground-truth.test.ts` checks every path against the samples.
import { expect, test } from 'bun:test';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  type PDFImage,
} from 'pdf-lib';
import { decodeThroughTransfer } from '../src/lum-decode.ts';
import { embedAlphaPng, embedPng } from '../src/png-alpha.ts';
import { embedPlainPng } from '../src/png-passthrough.ts';

function chunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

function paeth(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft;
  const byLeft = Math.abs(estimate - left);
  const byUp = Math.abs(estimate - up);
  const byUpLeft = Math.abs(estimate - upLeft);
  return byLeft <= byUp && byLeft <= byUpLeft ? left : byUp <= byUpLeft ? up : upLeft;
}

/** Filter `samples` row by row, cycling through the five PNG filter types. */
function filtered(samples: Uint8Array, height: number, stride: number, pixelBytes: number): Buffer {
  const out = Buffer.alloc(height * (stride + 1));
  for (let row = 0; row < height; row += 1) {
    const filter = row % 5;
    out[row * (stride + 1)] = filter;
    for (let at = 0; at < stride; at += 1) {
      const left = at >= pixelBytes ? samples[row * stride + at - pixelBytes]! : 0;
      const up = row > 0 ? samples[(row - 1) * stride + at]! : 0;
      const upLeft =
        row > 0 && at >= pixelBytes ? samples[(row - 1) * stride + at - pixelBytes]! : 0;
      const predicted = [0, left, up, (left + up) >> 1, paeth(left, up, upLeft)][filter]!;
      out[row * (stride + 1) + 1 + at] = (samples[row * stride + at]! - predicted) & 0xff;
    }
  }
  return out;
}

interface Picture {
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly colourType: number;
  readonly extra?: readonly Buffer[];
  /** Split the image data over two chunks. */
  readonly splitData?: boolean;
  /** Adam7 interlacing. */
  readonly interlaced?: boolean;
  /** A colour-key tRNS chunk that matches the first pixel. */
  readonly keyFirstPixel?: boolean;
}

const PASS_X = [0, 4, 0, 2, 0, 1, 0];
const PASS_Y = [0, 0, 4, 0, 2, 0, 1];
const STEP_X = [8, 8, 4, 4, 2, 2, 1];
const STEP_Y = [8, 8, 8, 4, 4, 2, 2];

/** The filtered Adam7 passes of `samples`, each pass filtered as its own image. */
function interlaced(samples: Uint8Array, width: number, height: number, bits: number): Buffer {
  const stride = Math.ceil((width * bits) / 8);
  const read = (x: number, y: number, at: number) =>
    bits >= 8
      ? samples[y * stride + x * (bits / 8) + at]!
      : (samples[y * stride + ((x * bits) >> 3)]! >> (8 - bits - ((x * bits) & 7))) &
        ((1 << bits) - 1);
  const passes: Buffer[] = [];
  for (let pass = 0; pass < 7; pass += 1) {
    const w = Math.ceil(Math.max(0, width - PASS_X[pass]!) / STEP_X[pass]!);
    const h = Math.ceil(Math.max(0, height - PASS_Y[pass]!) / STEP_Y[pass]!);
    if (w === 0 || h === 0) continue;
    const passStride = Math.ceil((w * bits) / 8);
    const out = new Uint8Array(h * passStride);
    for (let y = 0; y < h; y += 1)
      for (let x = 0; x < w; x += 1) {
        const sx = PASS_X[pass]! + x * STEP_X[pass]!;
        const sy = PASS_Y[pass]! + y * STEP_Y[pass]!;
        if (bits >= 8)
          for (let at = 0; at < bits / 8; at += 1)
            out[y * passStride + x * (bits / 8) + at] = read(sx, sy, at);
        else
          out[y * passStride + ((x * bits) >> 3)]! |=
            read(sx, sy, 0) << (8 - bits - ((x * bits) & 7));
      }
    passes.push(filtered(out, h, passStride, Math.max(1, bits / 8)));
  }
  return Buffer.concat(passes);
}

/** A PNG with deterministic samples that vary in both directions. */
function png(picture: Picture): Uint8Array {
  const { width, height, depth, colourType } = picture;
  const channels = [1, 0, 3, 1, 2, 0, 4][colourType]!;
  const stride = Math.ceil((width * channels * depth) / 8);
  const samples = new Uint8Array(height * stride);
  let seed = 7 + depth * 31 + colourType;
  for (let at = 0; at < samples.length; at += 1) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    samples[at] = (seed >> 11) & 0xff;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = depth;
  header[9] = colourType;
  header[12] = picture.interlaced ? 1 : 0;
  const data = deflateSync(
    picture.interlaced
      ? interlaced(samples, width, height, channels * depth)
      : filtered(samples, height, stride, Math.max(1, (channels * depth) / 8))
  );
  const cut = picture.splitData ? Math.floor(data.length / 2) : data.length;
  // A 16-bit key is the first sample's two bytes; an 8-bit key is its byte, zero-extended.
  const key = Buffer.alloc(channels * 2);
  for (let c = 0; c < channels; c += 1)
    if (depth === 16) key.set(samples.subarray(c * 2, c * 2 + 2), c * 2);
    else key[c * 2 + 1] = samples[c]!;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    ...(picture.extra ?? []),
    ...(picture.keyFirstPixel ? [chunk('tRNS', key)] : []),
    chunk('IDAT', data.subarray(0, cut)),
    ...(cut < data.length ? [chunk('IDAT', data.subarray(cut))] : []),
    chunk('IEND', new Uint8Array(0)),
  ]);
}

function number(dict: PDFDict, name: string): number {
  const value = dict.lookup(PDFName.of(name));
  if (!(value instanceof PDFNumber)) throw new Error(`no ${name}`);
  return value.asNumber();
}

/** The decoded samples of an image stream, one byte for each component. */
function samplesOf(stream: PDFRawStream): { rgb: number[]; channels: number } {
  const dict = stream.dict;
  const width = number(dict, 'Width');
  const height = number(dict, 'Height');
  const depth = number(dict, 'BitsPerComponent');
  const space = dict.lookup(PDFName.of('ColorSpace'));
  const palette =
    space instanceof PDFArray ? (space.lookup(3) as PDFHexString).asBytes() : undefined;
  const components = space === PDFName.of('DeviceRGB') ? 3 : 1;
  let bytes = new Uint8Array(inflateSync(stream.contents));
  const stride = Math.ceil((width * components * depth) / 8);
  const parms = dict.lookup(PDFName.of('DecodeParms'));
  if (parms instanceof PDFDict) {
    expect(number(parms, 'Predictor')).toBe(15);
    expect(number(parms, 'Columns')).toBe(width);
    const pixelBytes = Math.max(1, (components * depth) / 8);
    const plain = new Uint8Array(height * stride);
    for (let row = 0; row < height; row += 1) {
      const filter = bytes[row * (stride + 1)]!;
      for (let at = 0; at < stride; at += 1) {
        const left = at >= pixelBytes ? plain[row * stride + at - pixelBytes]! : 0;
        const up = row > 0 ? plain[(row - 1) * stride + at]! : 0;
        const upLeft =
          row > 0 && at >= pixelBytes ? plain[(row - 1) * stride + at - pixelBytes]! : 0;
        const predicted = [0, left, up, (left + up) >> 1, paeth(left, up, upLeft)][filter]!;
        plain[row * stride + at] = (bytes[row * (stride + 1) + 1 + at]! + predicted) & 0xff;
      }
    }
    bytes = plain;
  }
  expect(bytes.length).toBe(height * stride);
  const out: number[] = [];
  for (let row = 0; row < height; row += 1) {
    for (let at = 0; at < width * components; at += 1) {
      const bit = at * depth;
      const byte = bytes[row * stride + (bit >> 3)]!;
      const value = (byte >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
      if (palette !== undefined) {
        for (let c = 0; c < 3; c += 1) out.push(palette[value * 3 + c]!);
      } else {
        // The general path scales a sample to eight bits.
        out.push(depth === 8 ? value : Math.round((value * 255) / ((1 << depth) - 1)));
      }
    }
  }
  return { rgb: out, channels: palette !== undefined ? 3 : components };
}

/** The picture as RGBA, whatever colour space and mask the image object uses. */
function rgbaOf(doc: PDFDocument, image: PDFImage): number[] {
  const stream = doc.context.lookup(image.ref);
  if (!(stream instanceof PDFRawStream)) throw new Error('no image stream');
  const colour = samplesOf(stream);
  const maskRef = stream.dict.get(PDFName.of('SMask'));
  const mask =
    maskRef instanceof PDFRef
      ? samplesOf(doc.context.lookup(maskRef) as PDFRawStream).rgb
      : undefined;
  // An 8-bit colour key mask: the samples equal their 8-bit values.
  const key = stream.dict.lookup(PDFName.of('Mask'));
  const range =
    key instanceof PDFArray ? key.asArray().map((v) => (v as PDFNumber).asNumber()) : [];
  if (range.length) expect(number(stream.dict, 'BitsPerComponent')).toBe(8);
  const out: number[] = [];
  for (let pixel = 0; pixel < image.width * image.height; pixel += 1) {
    const rgb = [0, 1, 2].map((c) => colour.rgb[colour.channels === 3 ? pixel * 3 + c : pixel]!);
    const keyed =
      range.length > 0 &&
      rgb
        .slice(0, colour.channels)
        .every((value, c) => value >= range[c * 2]! && value <= range[c * 2 + 1]!);
    out.push(...rgb, keyed ? 0 : mask ? mask[pixel]! : 255);
  }
  return out;
}

async function general(bytes: Uint8Array): Promise<number[]> {
  const doc = await PDFDocument.create();
  const image = await doc.embedPng(bytes);
  await image.embed();
  return rgbaOf(doc, image);
}

const palette = (entries: number): Buffer =>
  chunk('PLTE', Buffer.from(Array.from({ length: entries * 3 }, (_, at) => (at * 37 + 11) & 255)));

const PLAIN: readonly (readonly [string, Picture])[] = [
  ['an 8-bit palette', { width: 13, height: 11, depth: 8, colourType: 3, extra: [palette(256)] }],
  ['a 4-bit palette', { width: 13, height: 11, depth: 4, colourType: 3, extra: [palette(16)] }],
  ['a 2-bit palette', { width: 13, height: 11, depth: 2, colourType: 3, extra: [palette(4)] }],
  ['a 1-bit palette', { width: 13, height: 11, depth: 1, colourType: 3, extra: [palette(2)] }],
  // Samples past the palette's last entry.
  ['a short palette', { width: 13, height: 11, depth: 8, colourType: 3, extra: [palette(5)] }],
  [
    'RGB with a gamma and an sRGB chunk',
    {
      width: 9,
      height: 12,
      depth: 8,
      colourType: 2,
      extra: [chunk('gAMA', Buffer.from([0, 0, 0xb1, 0x8f])), chunk('sRGB', Buffer.from([0]))],
      splitData: true,
    },
  ],
  ['4-bit grey', { width: 9, height: 12, depth: 4, colourType: 0 }],
];

for (const [name, picture] of PLAIN) {
  test(`${name} keeps its compressed data and its pixels`, async () => {
    const bytes = png(picture);
    const doc = await PDFDocument.create();
    const image = await embedPlainPng(doc, bytes);
    expect(image).not.toBeNull();
    expect(rgbaOf(doc, image!)).toEqual(await general(bytes));
  });
}

const ALPHA: readonly (readonly [string, Picture])[] = [
  ['RGB with alpha', { width: 13, height: 11, depth: 8, colourType: 6, splitData: true }],
  ['grey with alpha', { width: 13, height: 11, depth: 8, colourType: 4 }],
];

for (const [name, picture] of ALPHA) {
  test(`${name} splits into the pixels and the mask of the general path`, async () => {
    const bytes = png(picture);
    const doc = await PDFDocument.create();
    const image = await embedAlphaPng(doc, bytes);
    expect(image).not.toBeNull();
    const stream = doc.context.lookup(image!.ref) as PDFRawStream;
    expect(stream.dict.get(PDFName.of('SMask'))).toBeInstanceOf(PDFRef);
    expect(rgbaOf(doc, image!)).toEqual(await general(bytes));
  });
}

test('an opaque alpha channel adds no mask', async () => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(2, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 6;
  const bytes = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.from([0, 10, 20, 30, 255, 40, 50, 60, 255]))),
    chunk('IEND', new Uint8Array(0)),
  ]);
  const doc = await PDFDocument.create();
  const image = await embedAlphaPng(doc, bytes);
  const stream = doc.context.lookup(image!.ref) as PDFRawStream;
  expect(stream.dict.get(PDFName.of('SMask'))).toBeUndefined();
  expect(rgbaOf(doc, image!)).toEqual(await general(bytes));
});

test('each direct path returns null for the pictures of the other', async () => {
  const doc = await PDFDocument.create();
  for (const picture of [
    { width: 4, height: 4, depth: 16, colourType: 2 },
    { width: 4, height: 4, depth: 8, colourType: 6 },
  ])
    expect(await embedPlainPng(doc, png(picture))).toBeNull();
  const keyed = png({
    width: 4,
    height: 4,
    depth: 8,
    colourType: 0,
    extra: [chunk('tRNS', Buffer.from([0, 7]))],
  });
  expect(await embedAlphaPng(doc, keyed)).toBeNull();
  expect(await embedPlainPng(doc, keyed)).not.toBeNull();
});

test('brightness and contrast adjust the palette of an indexed picture', async () => {
  const bytes = png({ width: 13, height: 11, depth: 4, colourType: 3, extra: [palette(16)] });
  const doc = await PDFDocument.create();
  const image = await embedPlainPng(doc, bytes);
  const transfer = { slope: 0.5, intercept: 0.4 };
  expect(decodeThroughTransfer(doc, image!.ref, transfer)).toBe(true);
  const stream = doc.context.lookup(image!.ref) as PDFRawStream;
  // An indexed image's `Decode` would map indexes, so the palette holds the adjustment.
  expect(stream.dict.get(PDFName.of('Decode'))).toBeUndefined();
  const expected = (await general(bytes)).map((value, at) =>
    at % 4 === 3
      ? value
      : Math.round(
          255 * Math.min(1, Math.max(0, transfer.slope * (value / 255) + transfer.intercept))
        )
  );
  expect(rgbaOf(doc, image!)).toEqual(expected);
});

const trns = (entries: number): Buffer =>
  chunk('tRNS', Buffer.from(Array.from({ length: entries }, (_, at) => (at * 53 + 3) & 255)));

const PALETTE_ALPHA: readonly (readonly [string, Picture])[] = [1, 2, 4, 8].map((depth) => [
  `a ${depth}-bit palette with transparency`,
  {
    width: 13,
    height: 11,
    depth,
    colourType: 3,
    extra: [palette(1 << depth), trns(1 << depth)],
  },
]);

for (const [name, picture] of [
  ...PALETTE_ALPHA,
  // Indexes past the tRNS chunk are opaque.
  [
    'a palette with a short tRNS chunk',
    { width: 13, height: 11, depth: 8, colourType: 3, extra: [palette(256), trns(5)] },
  ] as const,
  // Indexes past the palette are black.
  [
    'a short palette with transparency',
    { width: 13, height: 11, depth: 4, colourType: 3, extra: [palette(5), trns(9)] },
  ] as const,
]) {
  test(`${name} keeps its compressed data and adds the mask of the general path`, async () => {
    const bytes = png(picture);
    const doc = await PDFDocument.create();
    const image = await embedPlainPng(doc, bytes);
    expect(image).not.toBeNull();
    const stream = doc.context.lookup(image!.ref) as PDFRawStream;
    expect(stream.dict.get(PDFName.of('SMask'))).toBeInstanceOf(PDFRef);
    expect(stream.dict.get(PDFName.of('DecodeParms'))).toBeInstanceOf(PDFDict);
    expect(rgbaOf(doc, image!)).toEqual(await general(bytes));
  });
}

test('an opaque palette tRNS chunk adds no mask', async () => {
  const bytes = png({
    width: 13,
    height: 11,
    depth: 8,
    colourType: 3,
    extra: [palette(256), chunk('tRNS', Buffer.from([255, 255]))],
  });
  const doc = await PDFDocument.create();
  const image = await embedPlainPng(doc, bytes);
  const stream = doc.context.lookup(image!.ref) as PDFRawStream;
  expect(stream.dict.get(PDFName.of('SMask'))).toBeUndefined();
  expect(rgbaOf(doc, image!)).toEqual(await general(bytes));
});

for (const [name, picture] of [
  ...PLAIN,
  ...ALPHA,
  ...PALETTE_ALPHA,
  [
    '8-bit RGB with a colour key',
    { width: 9, height: 7, depth: 8, colourType: 2, keyFirstPixel: true },
  ] as const,
]) {
  test(`${name} paints the pixels of the library decoder through embedPng`, async () => {
    const bytes = png(picture);
    const doc = await PDFDocument.create();
    const image = await embedPng(doc, bytes);
    await image.embed();
    expect(rgbaOf(doc, image)).toEqual(await general(bytes));
  });
}

test('an 8-bit RGB colour key becomes a colour key mask on the samples', async () => {
  const bytes = png({ width: 9, height: 7, depth: 8, colourType: 2, keyFirstPixel: true });
  const doc = await PDFDocument.create();
  const image = await embedPng(doc, bytes);
  const stream = doc.context.lookup(image.ref) as PDFRawStream;
  expect(stream.dict.get(PDFName.of('SMask'))).toBeUndefined();
  expect(stream.dict.lookup(PDFName.of('Mask'))).toBeInstanceOf(PDFArray);
  expect(rgbaOf(doc, image)[3]).toBe(0);
});

test('the transfer leaves an image unchanged when its palette is not RGB or not a string', async () => {
  const transfer = { slope: 0.5, intercept: 0.4 };
  for (const space of [
    ['Indexed', 'DeviceGray', 1, PDFHexString.of('00ff')],
    ['Indexed', 'DeviceRGB', 1, [0, 0, 0, 255, 255, 255]],
  ]) {
    const doc = await PDFDocument.create();
    const ref = doc.context.register(
      doc.context.stream(new Uint8Array(1), { Width: 1, Height: 1, ColorSpace: space })
    );
    const before = doc.context.lookup(ref)!.toString();
    expect(decodeThroughTransfer(doc, ref, transfer)).toBe(false);
    expect(doc.context.lookup(ref)!.toString()).toBe(before);
  }
});
