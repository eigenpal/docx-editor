/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A GIF picture converts once for each image object in the PDF, not once for each place that
// draws it. Each place still reads its own validated bytes, and a failed conversion is never
// remembered. ECMA-376 Part 1: 15.2.14 (Image Part), a:blip/@r:embed (CT_Blip, 20.1.8.13), and
// w:lvlPicBulletId (CT_DecimalNumber, 17.9.9).
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { PDFDict, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import type { FontBackedExportCapabilities } from '@docx-editor.dev/core/export';
import { Work } from '../src/context.ts';
import * as gif from '../src/gif-png.ts';
import { ImageWriter } from '../src/images.ts';
import { exportPdf } from '../src/index.ts';

const gifToPng = gif.gifToPng;
/** Every call of the converter, also a second call for the same byte array and a retry. */
let conversions = 0;
/** The next conversions that fail, as when an allocation fails. */
let failures = 0;
let spy: ReturnType<typeof spyOn<typeof gif, 'gifToPng'>>;

beforeEach(() => {
  conversions = 0;
  failures = 0;
  spy = spyOn(gif, 'gifToPng').mockImplementation((bytes) => {
    conversions += 1;
    if (failures === 0) return gifToPng(bytes);
    failures -= 1;
    return null;
  });
});

// The other files of a serial run get the original function, and no byte array stays in the
// call list of the spy.
afterEach(() => {
  spy.mockRestore();
});

const decode = (base64: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
/** 3 × 2 pixels: red, green, transparent / white, transparent, red. */
const GIF = decode('R0lGODlhAwACAIEAAP///wD/AP8AAAAAgCH5BAEAAAMALAAAAAADAAIAAAgJAAUEGABggICAADs=');
/** The same picture with another palette. */
const OTHER_GIF = GIF.slice();
OTHER_GIF[13] = 0x40;
/** A sound header, and image data that stops early. */
const CUT_GIF = GIF.slice(0, -8);

const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const relationships = (...targets: readonly string[]): Uint8Array<ArrayBuffer> =>
  strToU8(
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      targets
        .map((target, at) => `<Relationship Id="g${at}" Type="${R}/image" Target="${target}"/>`)
        .join('') +
      `</Relationships>`
  );

/**
 * A document that draws `body`, a list of media indexes with an optional effect, one picture in
 * each paragraph. `header` draws the first media part in a header part, on each page.
 */
function documentWith(
  media: readonly Uint8Array<ArrayBuffer>[],
  body: readonly Readonly<{ media: number; effect?: string; pageBreak?: boolean }>[],
  header = false
): Uint8Array {
  const files = unzipSync(
    new Uint8Array(readFileSync(new URL('../../../e2e/fixtures/images-crop.docx', import.meta.url)))
  );
  const xml = strFromU8(files['word/document.xml']!);
  const picture = xml.match(/<w:p>.*?<\/w:p>/)![0];
  const draw = (at: number, effect = ''): string => {
    const drawn = picture.replace(
      /<a:blip r:embed="[^"]+"><\/a:blip>/,
      `<a:blip r:embed="g${at}">${effect}</a:blip>`
    );
    expect(drawn).not.toBe(picture);
    return drawn;
  };
  const targets = media.map((bytes, at) => {
    files[`word/media/picture${at}.gif`] = bytes;
    return `media/picture${at}.gif`;
  });
  const story = body
    .map(({ media: at, effect, pageBreak }) => {
      const drawn = draw(at, effect);
      return pageBreak ? drawn.replace('<w:p>', '<w:p><w:r><w:br w:type="page"/></w:r>') : drawn;
    })
    .join('');
  files['word/document.xml'] = strToU8(xml.replace(picture, story));
  let types = strFromU8(files['[Content_Types].xml']!).replace(
    '<Default',
    '<Default Extension="gif" ContentType="image/gif"/><Default'
  );
  if (header) {
    const open = xml.match(/<w:document[^>]*>/)![0].replace('<w:document', '<w:hdr');
    files['word/header1.xml'] = strToU8(`${open}${draw(0)}</w:hdr>`);
    files['word/_rels/header1.xml.rels'] = relationships(...targets);
    types = types.replace(
      '</Types>',
      '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/></Types>'
    );
    files['word/document.xml'] = strToU8(
      strFromU8(files['word/document.xml']!).replace(
        /<w:sectPr([^>]*)>/,
        `<w:sectPr$1><w:headerReference xmlns:r="${R}" w:type="default" r:id="h1"/>`
      )
    );
  }
  files['[Content_Types].xml'] = strToU8(types);
  files['word/_rels/document.xml.rels'] = strToU8(
    strFromU8(relationships(...targets)).replace(
      '</Relationships>',
      header
        ? `<Relationship Id="h1" Type="${R}/header" Target="header1.xml"/></Relationships>`
        : '</Relationships>'
    )
  );
  return zipSync(files);
}

const convert = (source: Uint8Array) =>
  exportPdf(source, { useSystemFonts: false, fidelityPolicy: 'best-effort' });

/** The colour images of the PDF: its image objects, without their soft masks. */
async function colourImages(bytes: Uint8Array): Promise<number> {
  const pdf = await PDFDocument.load(bytes);
  return pdf.context
    .enumerateIndirectObjects()
    .filter(
      ([, object]) =>
        object instanceof PDFRawStream &&
        object.dict.get(PDFName.of('Subtype')) === PDFName.of('Image') &&
        object.dict.get(PDFName.of('ColorSpace')) === PDFName.of('DeviceRGB')
    ).length;
}

test('one GIF in two parts, a header, and many paragraphs converts once', async () => {
  const body = Array.from({ length: 12 }, (_, at) => ({ media: at % 2, pageBreak: at % 4 === 3 }));
  const result = await convert(documentWith([GIF, GIF], body, true));
  expect(result.diagnostics).toEqual([]);
  expect(result.pageCount).toBeGreaterThanOrEqual(4);
  expect(conversions).toBe(1);
  expect(await colourImages(result.bytes)).toBe(1);
  const pdf = await PDFDocument.load(result.bytes);
  for (const page of pdf.getPages())
    expect(page.node.Resources()!.lookup(PDFName.of('XObject'), PDFDict).keys()).toHaveLength(1);
});

test('each different GIF converts, and a second export converts again', async () => {
  const source = documentWith(
    [GIF, OTHER_GIF],
    [{ media: 0 }, { media: 1 }, { media: 0 }, { media: 1 }]
  );
  const first = await convert(source);
  expect(conversions).toBe(2);
  expect(await colourImages(first.bytes)).toBe(2);
  // Nothing outlives an export.
  const second = await convert(source);
  expect(conversions).toBe(4);
  expect(Buffer.from(second.bytes).equals(Buffer.from(first.bytes))).toBe(true);
});

test('a GIF converts once for each brightness that needs its own image object', async () => {
  const effects = ['', '<a:lum bright="30000"/>', '<a:lum bright="-20000"/>'];
  const body = Array.from({ length: 9 }, (_, at) => ({ media: 0, effect: effects[at % 3] }));
  const result = await convert(documentWith([GIF], body));
  expect(result.diagnostics).toEqual([]);
  expect(conversions).toBe(3);
  expect(await colourImages(result.bytes)).toBe(3);
});

test('an unreadable GIF is reported on each page, and a sound GIF beside it still draws', async () => {
  const body = [
    { media: 0 },
    { media: 1 },
    { media: 0, pageBreak: true },
    { media: 1 },
    { media: 0 },
  ];
  const result = await convert(documentWith([CUT_GIF, GIF], body));
  expect(
    result.diagnostics.map(({ code, message, pageIndex, severity }) => ({
      code,
      message,
      pageIndex,
      severity,
    }))
  ).toEqual(
    [0, 1].map((pageIndex) => ({
      code: 'drawing',
      message: 'GIF picture could not be decoded',
      pageIndex,
      severity: 'unsupported',
    }))
  );
  expect(await colourImages(result.bytes)).toBe(1);
  await expect(
    exportPdf(documentWith([CUT_GIF], [{ media: 0 }]), {
      useSystemFonts: false,
      fidelityPolicy: 'strict',
    })
  ).rejects.toThrow();
});

/** A writer over a session that answers `reads` in turn, as one picture is drawn again. */
async function writerWith(reads: readonly (Uint8Array | null)[]) {
  const doc = await PDFDocument.create();
  let read = 0;
  const session = { validatedImageBytes: () => reads[read++]?.slice() ?? null };
  const work = new Work(new AbortController().signal);
  const writer = new ImageWriter(doc, session as unknown as FontBackedExportCapabilities, work);
  const page = doc.addPage([200, 200]);
  const resource = { kind: 'ready', mime: 'image/gif', contentId: 'same' };
  const corners = [
    { x: 10, y: 10 },
    { x: 30, y: 10 },
    { x: 30, y: 30 },
    { x: 10, y: 30 },
  ];
  const visit = {
    page: { index: 0, box: { x: 0, y: 0 } },
    drawingOrigin: { x: 10, y: 10 },
    drawing: {
      x: 10,
      y: 10,
      width: 20,
      height: 20,
      resource,
      accessibility: {},
      effects: {},
      placeholderGraphicKind: null,
      crop: { left: 0, top: 0, right: 0, bottom: 0 },
      geometry: { transformedCorners: corners, clipFallback: 'none' },
    },
  } as unknown as Parameters<typeof writer.paint>[0];
  const bullet = { resource } as unknown as Parameters<typeof writer.paintListMarkerPicture>[0];
  const box = { x: 1, y: 1, width: 9, height: 9 };
  return {
    work,
    reads: () => read,
    uses: [
      ['drawing', () => writer.paint(visit, page)],
      ['bullet', () => writer.paintListMarkerPicture(bullet, box, page, 0)],
    ] as const,
  };
}

for (const kind of ['drawing', 'bullet'] as const) {
  test(`a ${kind} whose bytes are no longer valid does not draw an embedded GIF`, async () => {
    const { work, reads, uses } = await writerWith([GIF, null, GIF]);
    const draw = new Map(uses).get(kind)!;
    expect(await draw()).toContain(' Do');
    expect(await draw()).toBe('');
    expect(work.diagnostics.map(({ message }) => message)).toEqual(
      kind === 'drawing' ? ['Image has no validated raster bytes'] : []
    );
    expect(await draw()).toContain(' Do');
    // Each use asks the session, so a disposed session or a stale handle always counts.
    expect(reads()).toBe(3);
    expect(conversions).toBe(1);
  });

  test(`a ${kind} tries a GIF again after a failed conversion`, async () => {
    const { work, uses } = await writerWith([GIF, GIF, GIF]);
    const draw = new Map(uses).get(kind)!;
    failures = 1;
    expect(await draw()).toBe('');
    expect(work.diagnostics.map(({ message }) => message)).toEqual(
      kind === 'drawing' ? ['GIF picture could not be decoded'] : []
    );
    expect(await draw()).toContain(' Do');
    expect(await draw()).toContain(' Do');
    expect(conversions).toBe(2);
  });
}

test('the count includes a second conversion of the same byte array', () => {
  gif.gifToPng(GIF);
  gif.gifToPng(GIF);
  expect(conversions).toBe(2);
});

test('list bullets and drawings share one conversion', async () => {
  const { uses } = await writerWith([GIF, GIF, GIF, GIF]);
  for (const [, draw] of [...uses, ...uses]) expect(await draw()).toContain(' Do');
  expect(conversions).toBe(1);
});
