/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A PNG whose structure or image data is not sound is refused with `PngDataError`, quickly.
// A sound PNG with chunks the paths do not read still embeds, and a tiny file cannot make the
// export allocate or block much more than a valid picture of the same size.
import { expect, test } from 'bun:test';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { PDFDocument, PDFRawStream } from 'pdf-lib';
import { embedPng, PngDataError } from '../src/png-alpha.ts';
import { readPngChunks } from '../src/png-chunks.ts';

/** A hang fails the test run instead of blocking it, where the event loop still turns. */
const LIMIT_MS = 5000;

function chunk(type: string, data: Uint8Array, length = data.length): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

function ihdr(width: number, height: number, depth: number, colourType: number, interlace = 0) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = depth;
  header[9] = colourType;
  header[12] = interlace;
  return chunk('IHDR', header);
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const IEND = chunk('IEND', new Uint8Array(0));
const TINY = deflateSync(Buffer.alloc(1));
const PLTE = chunk('PLTE', Buffer.from(Array.from({ length: 12 }, (_, at) => at * 20)));

/** Scanlines with filter type 0 and samples that do not compress well. */
function scanlines(height: number, stride: number, filter = 0): Buffer {
  const out = Buffer.alloc(height * (stride + 1));
  for (let at = 0; at < out.length; at += 1) out[at] = (at * 2654435761) >>> 13;
  for (let row = 0; row < height; row += 1) out[row * (stride + 1)] = filter;
  return out;
}

interface Options {
  readonly width?: number;
  readonly height?: number;
  readonly depth?: number;
  readonly colourType?: number;
  readonly interlace?: number;
  readonly extra?: readonly Buffer[];
  /** The zlib stream, already compressed. */
  readonly data?: Uint8Array;
  /** Bytes cut from the end of the zlib stream. */
  readonly cut?: number;
}

/** A 64 × 64 PNG; `stride` is for a non-interlaced picture. */
function png(options: Options, stride: number): Buffer {
  const { width = 64, height = 64, depth = 8, colourType = 6, interlace = 0 } = options;
  let data = options.data ?? deflateSync(scanlines(height, stride));
  if (options.cut) data = data.subarray(0, data.length - options.cut);
  return Buffer.concat([
    SIGNATURE,
    ihdr(width, height, depth, colourType, interlace),
    ...(options.extra ?? []),
    chunk('IDAT', data),
    IEND,
  ]);
}

/** `bytes` with the last byte of the zlib check value changed. The IDAT chunk is the last before IEND. */
function wrongCheckValue(bytes: Buffer): Buffer {
  const out = Buffer.from(bytes);
  // IEND is 12 bytes and the IDAT CRC is 4; the reader does not check chunk CRCs.
  out[out.length - 17] ^= 0xff;
  return out;
}

async function refused(bytes: Uint8Array): Promise<void> {
  const doc = await PDFDocument.create();
  const started = performance.now();
  await expect(embedPng(doc, bytes)).rejects.toBeInstanceOf(PngDataError);
  expect(performance.now() - started).toBeLessThan(LIMIT_MS);
}

/** Adam7 scanlines of a 64 × 64 picture with `bytes` per pixel, every filter type 0. */
function adam7(bytes: number): Buffer {
  const passes = [
    [8, 8],
    [8, 8],
    [16, 8],
    [16, 16],
    [32, 16],
    [32, 32],
    [64, 32],
  ] as const;
  return Buffer.concat(passes.map(([width, height]) => scanlines(height, width * bytes)));
}

const TRNS = chunk('tRNS', Buffer.from([0, 128]));
const KEY = chunk('tRNS', Buffer.from([0, 7]));

/** Pictures of each path, with `cut` bytes cut from the end of the zlib stream. */
const TRUNCATED: readonly (readonly [string, (cut: number) => Buffer])[] = [
  ['RGBA', (cut) => png({ cut }, 256)],
  ['grey with alpha', (cut) => png({ colourType: 4, cut }, 128)],
  ['RGB', (cut) => png({ colourType: 2, cut }, 192)],
  ['palette', (cut) => png({ colourType: 3, extra: [PLTE], cut }, 64)],
  ['palette with transparency', (cut) => png({ colourType: 3, extra: [PLTE, TRNS], cut }, 64)],
  ['16-bit RGBA', (cut) => png({ depth: 16, cut }, 512)],
  ['16-bit grey', (cut) => png({ depth: 16, colourType: 0, cut }, 128)],
  ['grey with a colour key', (cut) => png({ colourType: 0, extra: [KEY], cut }, 64)],
  ['interlaced RGBA', (cut) => png({ interlace: 1, data: deflateSync(adam7(4)), cut }, 0)],
  [
    'interlaced palette',
    (cut) =>
      png({ colourType: 3, interlace: 1, extra: [PLTE], data: deflateSync(adam7(1)), cut }, 0),
  ],
];

for (const [name, build] of TRUNCATED) {
  test(
    `whole ${name} image data embeds`,
    async () => {
      const doc = await PDFDocument.create();
      expect((await embedPng(doc, build(0))).width).toBe(64);
    },
    LIMIT_MS
  );
  // The compressed data is whole and only its check value is missing or wrong. Common decoders
  // show such a picture, so it embeds, with a stream that a strict reader accepts.
  test(
    `${name} image data with a wrong or missing check value embeds a sound stream`,
    async () => {
      for (const bytes of [build(4), wrongCheckValue(build(0))]) {
        const doc = await PDFDocument.create();
        const image = await embedPng(doc, bytes);
        expect(image.width).toBe(64);
        for (const [, object] of doc.context.enumerateIndirectObjects())
          if (object instanceof PDFRawStream)
            expect(() => inflateSync(object.contents)).not.toThrow();
      }
    },
    LIMIT_MS
  );
  // Cutting into the compressed data: a few bytes, and many bytes.
  for (const cut of [6, 40])
    test(
      `${name} image data short by ${cut} bytes is refused`,
      () => refused(build(cut)),
      LIMIT_MS
    );
}

const MALFORMED: readonly (readonly [string, () => Buffer])[] = [
  [
    'a corrupt zlib header',
    () => png({ data: Buffer.from([0x78, 0x9c, 0xff, 0xff, 0xff, 0xff, 0x00, 0x01]) }, 0),
  ],
  [
    'a zlib stream with a preset dictionary',
    () => {
      const data = Buffer.from(deflateSync(scanlines(64, 256)));
      // FDICT set; 0x78bb is still a multiple of 31.
      data[1] = 0xbb;
      return png({ data }, 0);
    },
  ],
  ['filter type 5', () => png({ data: deflateSync(scanlines(64, 256, 5)) }, 0)],
  // An inflate bomb: the limit stops the output one byte past the expected size.
  [
    'image data that inflates past the expected size',
    () => png({ data: deflateSync(Buffer.alloc(64 << 20)) }, 0),
  ],
  [
    'a chunk past the end of the file',
    () => {
      const bytes = png({}, 256);
      return Buffer.concat([bytes.subarray(0, 33), chunk('tEXt', Buffer.from('a'), 1 << 30)]);
    },
  ],
  ['a width of 0', () => png({ width: 0 }, 256)],
  ['a height of 0', () => png({ height: 0 }, 256)],
  ['a width above 2^31', () => png({ width: 0x80000000, height: 1, data: TINY }, 0)],
  ['too many pixels', () => png({ width: 65535, height: 65535, data: TINY }, 0)],
  ['a width above the dimension cap', () => png({ width: 65537, height: 1, data: TINY }, 0)],
  // Empty image data is not a picture, even though a short stream pads with empty rows.
  ['empty image data', () => png({ data: deflateSync(Buffer.alloc(0)) }, 0)],
  ['image data shorter than one scanline', () => png({ data: deflateSync(Buffer.alloc(256)) }, 0)],
  [
    'a palette length that is not a multiple of 3',
    () => png({ colourType: 3, extra: [chunk('PLTE', Buffer.alloc(10))] }, 64),
  ],
  [
    'a palette of more than 256 entries',
    () => png({ colourType: 3, extra: [chunk('PLTE', Buffer.alloc(771))] }, 64),
  ],
  ['a palette picture without a palette', () => png({ colourType: 3 }, 64)],
  ['16-bit palette samples', () => png({ colourType: 3, depth: 16, extra: [PLTE] }, 128)],
  ['4-bit RGB samples', () => png({ colourType: 2, depth: 4 }, 96)],
  ['an undefined colour type', () => png({ colourType: 5 }, 64)],
  ['an unknown interlace method', () => png({ interlace: 2 }, 256)],
  [
    'a bad signature',
    () => {
      const bytes = png({}, 256);
      bytes[1] = 0x51;
      return bytes;
    },
  ],
  [
    'no header first',
    () => {
      const bytes = png({}, 256);
      return Buffer.concat([SIGNATURE, PLTE, bytes.subarray(8)]);
    },
  ],
  ['no image data', () => Buffer.concat([SIGNATURE, ihdr(64, 64, 8, 6), IEND])],
  ['only a signature', () => SIGNATURE],
];

for (const [name, build] of MALFORMED)
  test(`a PNG with ${name} is refused`, () => refused(build()), LIMIT_MS);

test('the decoded size is computed without overflow', () => {
  // 2^31 - 1 square has 2^62 pixels, far past the cap and past exact doubles.
  const bytes = png({ width: 0x7fffffff, height: 0x7fffffff, depth: 16, data: TINY }, 0);
  expect(() => readPngChunks(bytes)).toThrow(PngDataError);
});

test(
  'image data with trailing bytes after the zlib stream still embeds',
  async () => {
    const data = Buffer.concat([deflateSync(scanlines(64, 512)), Buffer.from([1, 2, 3, 4, 5])]);
    const doc = await PDFDocument.create();
    const image = await embedPng(doc, png({ depth: 16, data }, 0));
    expect([image.width, image.height]).toEqual([64, 64]);
  },
  LIMIT_MS
);

for (const [name, tail] of [
  ['trailing bytes', Buffer.from('JUNKJUNK')],
  ['a second zlib stream', deflateSync(scanlines(64, 64))],
] as const)
  test(`${name} after the zlib stream do not go into the PDF`, async () => {
    const stream = deflateSync(scanlines(64, 64));
    const doc = await PDFDocument.create();
    const image = await embedPng(
      doc,
      png({ colourType: 0, data: Buffer.concat([stream, tail]) }, 0)
    );
    const object = doc.context.lookup(image.ref) as PDFRawStream;
    // The file's own stream, without what follows it.
    expect(Buffer.from(object.contents)).toEqual(stream);
  });

test('a PLTE chunk on a picture that is not a palette picture is not read', async () => {
  for (const plte of [Buffer.alloc(10), Buffer.alloc(771), Buffer.alloc(0)]) {
    const doc = await PDFDocument.create();
    const bytes = png({ colourType: 2, extra: [chunk('PLTE', plte)] }, 192);
    expect(readPngChunks(bytes).palette).toBeUndefined();
    expect((await embedPng(doc, bytes)).width).toBe(64);
  }
});

test('a 65-byte 16-bit picture of 10000 × 10000 pixels is refused at once', async () => {
  const bytes = png(
    { width: 10_000, height: 10_000, depth: 16, colourType: 2, data: deflateSync(Buffer.alloc(0)) },
    0
  );
  expect(bytes.length).toBe(65);
  const before = process.memoryUsage().rss;
  const started = performance.now();
  await expect(embedPng(await PDFDocument.create(), bytes)).rejects.toBeInstanceOf(PngDataError);
  expect(performance.now() - started).toBeLessThan(500);
  expect(process.memoryUsage().rss - before).toBeLessThan(64 << 20);
});

test('an 89-byte interlaced palette picture of 10000 × 10000 pixels is refused at once', async () => {
  const bytes = png(
    {
      width: 10_000,
      height: 10_000,
      depth: 2,
      colourType: 3,
      interlace: 1,
      extra: [PLTE],
      data: deflateSync(Buffer.alloc(0)),
    },
    0
  );
  expect(bytes.length).toBe(89);
  const before = process.memoryUsage().rss;
  const started = performance.now();
  await expect(embedPng(await PDFDocument.create(), bytes)).rejects.toBeInstanceOf(PngDataError);
  expect(performance.now() - started).toBeLessThan(500);
  expect(process.memoryUsage().rss - before).toBeLessThan(64 << 20);
});

test(
  'the same interlaced picture with one scanline embeds within the cost of its pixels',
  async () => {
    // The first Adam7 pass of a 10000-pixel row holds 1250 pixels of 2 bits.
    const bytes = png(
      {
        width: 10_000,
        height: 10_000,
        depth: 2,
        colourType: 3,
        interlace: 1,
        extra: [PLTE],
        data: deflateSync(Buffer.alloc(1 + 313, 0)),
      },
      0
    );
    const before = process.memoryUsage().rss;
    let pauses = 0;
    const image = await embedPng(await PDFDocument.create(), bytes, async () => {
      pauses += 1;
      await new Promise<void>((resolve) => setImmediate(resolve));
    });
    expect([image.width, image.height]).toEqual([10_000, 10_000]);
    // 25 MB of scanlines, twice: interlaced and flat. The old general path used 0.9 GB.
    expect(process.memoryUsage().rss - before).toBeLessThan(300 << 20);
    // The loops over 50 MB of samples paused many times.
    expect(pauses).toBeGreaterThan(10);
  },
  LIMIT_MS * 2
);

test('a pause that throws stops the work with its error', async () => {
  const bytes = png({ width: 2000, height: 2000, data: deflateSync(scanlines(2000, 8000, 4)) }, 0);
  const stop = new Error('stopped');
  await expect(
    embedPng(await PDFDocument.create(), bytes, async () => {
      throw stop;
    })
  ).rejects.toBe(stop);
});

test(
  'animation and text chunks are not read',
  async () => {
    // Frame data that stops early and a text chunk without its terminator at the end of the file.
    const frame = Buffer.concat([Buffer.alloc(4), deflateSync(scanlines(64, 512)).subarray(0, 20)]);
    const control = Buffer.alloc(26);
    control.writeUInt32BE(64, 4);
    control.writeUInt32BE(64, 8);
    const bytes = Buffer.concat([
      SIGNATURE,
      ihdr(64, 64, 16, 6),
      chunk('acTL', Buffer.from([0, 0, 0, 2, 0, 0, 0, 0])),
      chunk('fcTL', control),
      chunk('IDAT', deflateSync(scanlines(64, 512))),
      chunk('fcTL', control),
      chunk('fdAT', frame),
      chunk('tEXt', Buffer.from('keyword-without-terminator')),
    ]);
    const doc = await PDFDocument.create();
    const image = await embedPng(doc, bytes);
    expect([image.width, image.height]).toEqual([64, 64]);
  },
  LIMIT_MS
);

test(
  'a tRNS chunk of the wrong length is ignored',
  async () => {
    const doc = await PDFDocument.create();
    const bytes = png({ colourType: 0, extra: [chunk('tRNS', Buffer.from([0]))] }, 64);
    expect(readPngChunks(bytes).transparency).toBe(false);
    expect((await embedPng(doc, bytes)).width).toBe(64);
  },
  LIMIT_MS
);

test('a complete stream that ends before the last scanline keeps its rows and leaves the rest empty', async () => {
  const doc = await PDFDocument.create();
  // 63 of 64 RGBA scanlines.
  const image = await embedPng(doc, png({ data: deflateSync(scanlines(63, 256)) }, 0));
  expect([image.width, image.height]).toEqual([64, 64]);
  const sizes: number[] = [];
  for (const [, object] of doc.context.enumerateIndirectObjects())
    if (object instanceof PDFRawStream) sizes.push(inflateSync(object.contents).length);
  // The colour stream and the mask hold every pixel of the picture.
  expect(sizes.sort((a, b) => a - b)).toEqual([64 * 64, 64 * 64 * 3]);
});
