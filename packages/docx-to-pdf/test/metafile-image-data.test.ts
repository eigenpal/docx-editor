/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// An image in a metafile picture whose data does not decode is left out of the picture, and a
// replay that fails outright declines the picture. Neither fails the export. Images that do
// draw take the picture's brightness and contrast like the rest of the picture.
import { afterEach, expect, test } from 'bun:test';
import { zlibSync } from 'fflate';
import { PDFArray, PDFDocument, PDFName, PDFRawStream, PDFRef, decodePDFRawStream } from 'pdf-lib';
import {
  ExportResourceError,
  type FontBackedExportCapabilities,
  type MetafileReplay,
} from '@docx-editor.dev/core/export';
import { lumTransfer } from '@docx-editor.dev/core/output';
import { installDrawingRenderers } from '@docx-editor.dev/core/store';
import { Work } from '../src/context.ts';
import { MetafileForms } from '../src/metafile-pdf.ts';

const chunk = (type: string, data: readonly number[]) => [
  0,
  0,
  0,
  data.length,
  ...[...type].map((char) => char.charCodeAt(0)),
  ...data,
  0,
  0,
  0,
  0,
];

/** A one-pixel blue RGB PNG. */
function bluePng(): Uint8Array {
  return new Uint8Array([
    ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    ...chunk('IHDR', [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]),
    ...chunk('IDAT', [...zlibSync(new Uint8Array([0, 0, 0, 255]))]),
    ...chunk('IEND', []),
  ]);
}

/** A PNG with a valid signature and header, and a zlib stream that does not inflate. */
function corruptPng(): Uint8Array {
  return new Uint8Array([
    ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    ...chunk('IHDR', [0, 0, 0, 2, 0, 0, 0, 2, 8, 2, 0, 0, 0]),
    ...chunk('IDAT', [0x78, 0x9c, 0xff, 0xff, 0xff, 0xff, 0x00, 0x01]),
    ...chunk('IEND', []),
  ]);
}

/** A palette PNG, with transparency when `alpha`, whose image data stops early. */
function truncatedPalettePng(alpha: boolean): Uint8Array {
  const rows = new Uint8Array(32 * 33).map((_, at) => (at % 33 === 0 ? 0 : (at * 7) & 1));
  const data = zlibSync(rows);
  return new Uint8Array([
    ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    ...chunk('IHDR', [0, 0, 0, 32, 0, 0, 0, 32, 8, 3, 0, 0, 0]),
    ...chunk('PLTE', [255, 0, 0, 0, 0, 255]),
    ...(alpha ? chunk('tRNS', [0]) : []),
    ...chunk('IDAT', [...data.subarray(0, data.length - 6)]),
    ...chunk('IEND', []),
  ]);
}

const METAFILE = { mime: 'image/x-emf', bytes: new Uint8Array([1]) } as const;

function install(replay: () => Promise<MetafileReplay | null>): void {
  installDrawingRenderers({ metafile: { replay } });
}

async function drawForm(): Promise<{ drawn: boolean; codes: string[] }> {
  const doc = await PDFDocument.create();
  const work = new Work(new AbortController().signal);
  const forms = new MetafileForms(doc, {} as FontBackedExportCapabilities, work);
  const form = await forms.form('/word/media/image1.emf', METAFILE, 0);
  await doc.save();
  return { drawn: form !== null, codes: work.diagnostics.map((diagnostic) => diagnostic.code) };
}

afterEach(() => installDrawingRenderers({ metafile: undefined }));

test('an encoded image whose data does not decode is left out and reported', async () => {
  install(async () => ({
    complete: true,
    drawing: {
      width: 10,
      height: 10,
      commands: [
        {
          kind: 'image',
          matrix: [10, 0, 0, 10, 0, 0],
          raster: { kind: 'encoded', mime: 'image/png', width: 2, height: 2, bytes: corruptPng() },
        },
        {
          kind: 'fill',
          evenOdd: false,
          paint: { r: 0, g: 0, b: 255, alpha: 1 },
          path: [
            { op: 'M', x: 0, y: 0 },
            { op: 'L', x: 10, y: 0 },
            { op: 'L', x: 10, y: 10 },
            { op: 'Z' },
          ],
        },
      ],
    },
  }));
  // The rest of the picture still draws.
  expect(await drawForm()).toEqual({ drawn: true, codes: ['metafile-image'] });
});

test('a replay that throws declines the picture instead of the export', async () => {
  install(async () => {
    throw new Error('malformed record');
  });
  expect(await drawForm()).toEqual({ drawn: false, codes: [] });
});

test('images in a washed-out picture are washed out too', async () => {
  const transfer = lumTransfer(70, -70)!;
  install(async () => ({
    complete: true,
    drawing: {
      width: 10,
      height: 10,
      commands: [
        {
          kind: 'image',
          matrix: [10, 0, 0, 10, 0, 0],
          raster: { kind: 'encoded', mime: 'image/png', width: 1, height: 1, bytes: bluePng() },
        },
        {
          kind: 'image',
          matrix: [10, 0, 0, 10, 0, 0],
          raster: { kind: 'rgba', width: 1, height: 1, data: new Uint8Array([0, 0, 255, 255]) },
        },
      ],
    },
  }));
  const doc = await PDFDocument.create();
  const work = new Work(new AbortController().signal);
  const forms = new MetafileForms(doc, {} as FontBackedExportCapabilities, work);
  const form = await forms.form('/word/media/image1.emf', METAFILE, 0, transfer);
  expect(form).not.toBeNull();
  expect(work.diagnostics).toEqual([]);
  const images = doc.context
    .enumerateIndirectObjects()
    .map(([, object]) => object)
    .filter(
      (object): object is PDFRawStream =>
        object instanceof PDFRawStream &&
        object.dict.get(PDFName.of('Subtype')) === PDFName.of('Image')
    );
  expect(images).toHaveLength(2);
  // The encoded image keeps its samples and decodes them through the transfer.
  const decode = images
    .map((image) => image.dict.lookupMaybe(PDFName.of('Decode'), PDFArray))
    .find(Boolean)!;
  const low = transfer.intercept;
  const high = transfer.slope + transfer.intercept;
  expect(decode.asArray().map((value) => Number(value.toString()))).toEqual([
    low,
    high,
    low,
    high,
    low,
    high,
  ]);
  // The RGBA image's samples are mapped directly.
  const mapped = images.find((image) => !image.dict.get(PDFName.of('Decode')))!;
  const level = Math.round(low * 255);
  expect([...decodePDFRawStream(mapped).decode()]).toEqual([level, level, 255]);
  // A second transfer is a second form; the same one reuses it.
  expect(await forms.form('/word/media/image1.emf', METAFILE, 0, transfer)).toBe(form as PDFRef);
  expect(await forms.form('/word/media/image1.emf', METAFILE, 0)).not.toBe(form);
});

for (const alpha of [false, true])
  test(`a palette image${alpha ? ' with transparency' : ''} whose data stops early is left out`, async () => {
    install(async () => ({
      complete: true,
      drawing: {
        width: 10,
        height: 10,
        commands: [
          {
            kind: 'image',
            matrix: [10, 0, 0, 10, 0, 0],
            raster: {
              kind: 'encoded',
              mime: 'image/png',
              width: 32,
              height: 32,
              bytes: truncatedPalettePng(alpha),
            },
          },
        ],
      },
    }));
    expect(await drawForm()).toEqual({ drawn: true, codes: ['metafile-image'] });
  }, 5000);

/** A 1024 × 1024 RGB PNG: 3 MiB of scanlines, more than one slice of the PNG loops. */
function largePng(): Uint8Array {
  const stride = 1024 * 3 + 1;
  const data = zlibSync(new Uint8Array(1024 * stride));
  // `chunk` writes one length byte; this IDAT needs two.
  const idat = chunk('IDAT', [...data]);
  idat[2] = data.length >> 8;
  return new Uint8Array([
    ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    ...chunk('IHDR', [0, 0, 4, 0, 0, 0, 4, 0, 8, 2, 0, 0, 0]),
    ...idat,
    ...chunk('IEND', []),
  ]);
}

test("a metafile's PNG pauses through the work budget, so cancellation stops it", async () => {
  install(async () => ({
    complete: true,
    drawing: {
      width: 10,
      height: 10,
      commands: [
        {
          kind: 'image',
          matrix: [10, 0, 0, 10, 0, 0],
          raster: {
            kind: 'encoded',
            mime: 'image/png',
            width: 1024,
            height: 1024,
            bytes: largePng(),
          },
        },
      ],
    },
  }));
  const doc = await PDFDocument.create();
  const work = new Work(new AbortController().signal);
  let pauses = 0;
  // The export is cancelled while the PNG loops run.
  work.yield = async () => {
    pauses += 1;
    throw new ExportResourceError('aborted', 'PDF conversion aborted');
  };
  const forms = new MetafileForms(doc, {} as FontBackedExportCapabilities, work);
  const error = await forms.form('/word/media/image1.emf', METAFILE, 0).catch((e: unknown) => e);
  expect(pauses).toBe(1);
  expect(error).toBeInstanceOf(ExportResourceError);
  expect((error as ExportResourceError).code).toBe('aborted');
}, 10_000);
