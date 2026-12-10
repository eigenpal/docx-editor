/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The native PNG paths paint the pixels the samples define. The expected pixels come from the
// generated samples, not from another decoder: a 16-bit sample paints as its high byte, a
// sample of fewer than 8 bits scales to the full range, and a colour key makes the pixels
// whose samples equal it fully transparent.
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
} from 'pdf-lib';
import { embedPng } from '../src/png-alpha.ts';

const CHANNELS = [1, 0, 3, 1, 2, 0, 4] as const;
const PASS_X = [0, 4, 0, 2, 0, 1, 0];
const PASS_Y = [0, 0, 4, 0, 2, 0, 1];
const STEP_X = [8, 8, 4, 4, 2, 2, 1];
const STEP_Y = [8, 8, 8, 4, 4, 2, 2];

interface Picture {
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly colourType: number;
  readonly interlaced: boolean;
  /** The sample values of each pixel, row by row, one value for each channel. */
  readonly samples: readonly (readonly number[])[];
  readonly palette?: Uint8Array;
  /** Palette alpha entries, or a colour key of one value for each channel. */
  readonly trns?: readonly number[];
}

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

/** The packed scanlines of the pixels at `xs` × `ys`, filtered with each filter type in turn. */
function scanlines(picture: Picture, xs: readonly number[], ys: readonly number[]): Buffer {
  const channels = CHANNELS[picture.colourType as 0];
  const bits = channels * picture.depth;
  const stride = Math.ceil((xs.length * bits) / 8);
  const packed = new Uint8Array(ys.length * stride);
  ys.forEach((y, row) =>
    xs.forEach((x, column) => {
      const pixel = picture.samples[y * picture.width + x]!;
      for (let channel = 0; channel < channels; channel += 1) {
        const value = pixel[channel]!;
        const bit = (column * channels + channel) * picture.depth;
        const at = row * stride + (bit >> 3);
        if (picture.depth === 16) {
          packed[at] = value >> 8;
          packed[at + 1] = value & 0xff;
        } else packed[at]! |= value << (8 - picture.depth - (bit & 7));
      }
    })
  );
  const pixelBytes = Math.max(1, bits >> 3);
  const out = Buffer.alloc(ys.length * (stride + 1));
  for (let row = 0; row < ys.length; row += 1) {
    const filter = row % 5;
    out[row * (stride + 1)] = filter;
    for (let at = 0; at < stride; at += 1) {
      const left = at >= pixelBytes ? packed[row * stride + at - pixelBytes]! : 0;
      const up = row > 0 ? packed[(row - 1) * stride + at]! : 0;
      const upLeft =
        row > 0 && at >= pixelBytes ? packed[(row - 1) * stride + at - pixelBytes]! : 0;
      const predicted = [0, left, up, (left + up) >> 1, paeth(left, up, upLeft)][filter]!;
      out[row * (stride + 1) + 1 + at] = (packed[row * stride + at]! - predicted) & 0xff;
    }
  }
  return out;
}

const range = (from: number, to: number, step: number) =>
  Array.from({ length: Math.max(0, Math.ceil((to - from) / step)) }, (_, at) => from + at * step);

function encode(picture: Picture): Buffer {
  const { width, height, depth, colourType, interlaced } = picture;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([depth, colourType, 0, 0, interlaced ? 1 : 0], 8);
  const rows = interlaced
    ? Buffer.concat(
        range(0, 7, 1).map((pass) => {
          const xs = range(PASS_X[pass]!, width, STEP_X[pass]!);
          const ys = range(PASS_Y[pass]!, height, STEP_Y[pass]!);
          return xs.length && ys.length ? scanlines(picture, xs, ys) : Buffer.alloc(0);
        })
      )
    : scanlines(picture, range(0, width, 1), range(0, height, 1));
  const trns = picture.trns
    ? colourType === 3
      ? Buffer.from(picture.trns)
      : Buffer.concat(picture.trns.map((value) => Buffer.from([value >> 8, value & 0xff])))
    : undefined;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    ...(picture.palette ? [chunk('PLTE', picture.palette)] : []),
    ...(trns ? [chunk('tRNS', trns)] : []),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', new Uint8Array(0)),
  ]);
}

/** The RGBA each pixel paints with, from the samples and the PNG rules alone. */
function expected(picture: Picture): number[] {
  const { depth, colourType, palette, trns } = picture;
  const top = (1 << depth) - 1;
  const eight = (value: number) =>
    depth === 16 ? value >> 8 : depth === 8 ? value : Math.round((value * 255) / top);
  const out: number[] = [];
  for (const pixel of picture.samples) {
    if (colourType === 3) {
      const index = pixel[0]!;
      const entry = index * 3 < palette!.length ? palette!.subarray(index * 3, index * 3 + 3) : [];
      out.push(entry[0] ?? 0, entry[1] ?? 0, entry[2] ?? 0, trns?.[index] ?? 255);
      continue;
    }
    const colours = colourType === 2 || colourType === 6 ? 3 : 1;
    const rgb = colours === 3 ? pixel.slice(0, 3) : [pixel[0]!, pixel[0]!, pixel[0]!];
    let alpha = colourType === 4 || colourType === 6 ? eight(pixel[colours]!) : 255;
    if (trns && trns.every((value, channel) => value === pixel[channel])) alpha = 0;
    out.push(...rgb.map(eight), alpha);
  }
  return out;
}

function number(dict: PDFDict, name: string): number {
  const value = dict.lookup(PDFName.of(name));
  if (!(value instanceof PDFNumber)) throw new Error(`no ${name}`);
  return value.asNumber();
}

/** The raw samples of an image stream, one array of component values for each pixel. */
function streamSamples(stream: PDFRawStream): {
  samples: number[][];
  depth: number;
  palette?: Uint8Array;
} {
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
  if (dict.lookup(PDFName.of('DecodeParms')) instanceof PDFDict) {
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
  const samples: number[][] = [];
  for (let row = 0; row < height; row += 1)
    for (let column = 0; column < width; column += 1) {
      const pixel: number[] = [];
      for (let channel = 0; channel < components; channel += 1) {
        const bit = (column * components + channel) * depth;
        const byte = bytes[row * stride + (bit >> 3)]!;
        pixel.push((byte >> (8 - depth - (bit & 7))) & ((1 << depth) - 1));
      }
      samples.push(pixel);
    }
  return { samples, depth, palette };
}

/** What a PDF reader paints for the image object: RGBA for each pixel. */
function painted(doc: PDFDocument, ref: PDFRef): number[] {
  const stream = doc.context.lookup(ref) as PDFRawStream;
  const { samples, depth, palette } = streamSamples(stream);
  const top = (1 << depth) - 1;
  const smask = stream.dict.get(PDFName.of('SMask'));
  const alpha =
    smask instanceof PDFRef ? streamSamples(doc.context.lookup(smask) as PDFRawStream) : null;
  const key = stream.dict.lookup(PDFName.of('Mask'));
  const keyRange =
    key instanceof PDFArray ? key.asArray().map((v) => (v as PDFNumber).asNumber()) : null;
  const out: number[] = [];
  samples.forEach((pixel, at) => {
    const rgb = palette
      ? [0, 1, 2].map((c) => palette[pixel[0]! * 3 + c]!)
      : (pixel.length === 3 ? pixel : [pixel[0]!, pixel[0]!, pixel[0]!]).map((value) =>
          Math.round((value * 255) / top)
        );
    let a = alpha ? alpha.samples[at]![0]! : 255;
    if (keyRange && pixel.every((v, c) => v >= keyRange[c * 2]! && v <= keyRange[c * 2 + 1]!))
      a = 0;
    out.push(...rgb, a);
  });
  return out;
}

/** A small deterministic random source. */
function random(seed: number): (limit: number) => number {
  let state = seed >>> 0 || 1;
  return (limit) => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state % limit;
  };
}

interface Options {
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly colourType: number;
  readonly interlaced: boolean;
  readonly transparency: boolean;
}

/**
 * A picture with random samples. With `transparency`, a palette gets a short tRNS chunk, and a
 * grey or RGB picture gets a colour key that a quarter of the pixels match. With a 16-bit key,
 * other pixels share its high bytes but not its low bytes.
 */
function picture(options: Options): Picture {
  const { width, height, depth, colourType, transparency } = options;
  const next = random(
    width * 977 + height * 131 + depth * 17 + colourType * 7 + (options.interlaced ? 3 : 0)
  );
  const channels = CHANNELS[colourType as 0];
  const top = (1 << depth) - 1;
  const samples = Array.from({ length: width * height }, () =>
    Array.from({ length: channels }, () => next(top + 1))
  );
  let palette: Uint8Array | undefined;
  let trns: number[] | undefined;
  if (colourType === 3) {
    // One entry fewer than the samples can name, so some samples are past the palette.
    const entries = Math.max(1, top);
    palette = Uint8Array.from({ length: entries * 3 }, () => next(256));
    if (transparency) trns = Array.from({ length: Math.max(1, entries >> 1) }, () => next(256));
  } else if (transparency && (colourType === 0 || colourType === 2)) {
    trns = samples[0]!.slice();
    samples.forEach((pixel, at) => {
      if (at > 0 && next(4) === 0) pixel.splice(0, channels, ...trns!);
      else if (depth === 16 && next(4) === 0)
        pixel.splice(0, channels, ...trns!.map((value) => value ^ 1));
    });
  }
  return { ...options, samples, palette, trns };
}

async function paints(subject: Picture): Promise<number[]> {
  const doc = await PDFDocument.create();
  const image = await embedPng(doc, encode(subject));
  await image.embed();
  return painted(doc, image.ref);
}

const KINDS: readonly (readonly [number, readonly number[]])[] = [
  [0, [1, 2, 4, 8, 16]],
  [2, [8, 16]],
  [3, [1, 2, 4, 8]],
  [4, [8, 16]],
  [6, [8, 16]],
];
const SIZES: readonly (readonly [number, number])[] = [
  ...range(1, 10, 1).flatMap((width) => range(1, 10, 1).map((height) => [width, height] as const)),
  [13, 11],
  [33, 17],
];

for (const colourType of [0, 2, 4, 6])
  test(`16-bit colour type ${colourType} paints the high byte of each sample`, async () => {
    for (const [width, height] of [
      [1, 1],
      [3, 2],
      [9, 7],
      [13, 11],
      [33, 17],
    ] as const) {
      const subject = picture({
        width,
        height,
        depth: 16,
        colourType,
        interlaced: false,
        transparency: false,
      });
      expect(await paints(subject)).toEqual(expected(subject));
    }
  });

for (const [colourType, depths] of KINDS)
  for (const depth of depths)
    test(`interlaced colour type ${colourType} at ${depth} bits paints its pixels at every size`, async () => {
      for (const [width, height] of SIZES) {
        const subject = picture({
          width,
          height,
          depth,
          colourType,
          interlaced: true,
          transparency: (width + height) % 2 === 0,
        });
        expect(await paints(subject)).toEqual(expected(subject));
      }
    });

for (const [colourType, depths] of [
  [0, [1, 2, 4, 8, 16]],
  [2, [8, 16]],
] as const)
  for (const depth of depths)
    test(`a ${colourType === 0 ? 'grey' : 'RGB'} colour key at ${depth} bits makes the matching pixels fully transparent`, async () => {
      for (const interlaced of [false, true])
        for (const [width, height] of [
          [5, 4],
          [13, 11],
        ] as const) {
          const subject = picture({
            width,
            height,
            depth,
            colourType,
            interlaced,
            transparency: true,
          });
          const truth = expected(subject);
          // The picture has transparent and opaque pixels.
          const alphas = truth.filter((_, at) => at % 4 === 3);
          expect(alphas).toContain(0);
          expect(alphas).toContain(255);
          expect(await paints(subject)).toEqual(truth);
        }
    });

test('a 16-bit colour key compares the low byte too', async () => {
  const subject = picture({
    width: 13,
    height: 11,
    depth: 16,
    colourType: 2,
    interlaced: false,
    transparency: true,
  });
  const nearKey = subject.samples.findIndex(
    (pixel) => pixel[0] === (subject.trns![0]! ^ 1) && pixel[1] === (subject.trns![1]! ^ 1)
  );
  expect(nearKey).toBeGreaterThan(0);
  const pixels = await paints(subject);
  // Same high bytes as the key, so the same colour, but opaque.
  expect(pixels[nearKey * 4 + 3]).toBe(255);
  expect(pixels[3]).toBe(0);
});

test('a colour key value past the bit depth makes no pixel transparent', async () => {
  const subject = {
    ...picture({
      width: 5,
      height: 4,
      depth: 4,
      colourType: 0,
      interlaced: false,
      transparency: false,
    }),
    trns: [16],
  };
  const pixels = await paints(subject);
  expect(pixels.filter((_, at) => at % 4 === 3).every((alpha) => alpha === 255)).toBe(true);
});
