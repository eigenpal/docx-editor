/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A picture whose PNG data is not sound is checked once per export, however often the document
// uses it, and each use still reports that the picture is left out.
import { expect, mock, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import * as png from '../src/png-alpha.ts';

const embedPng = png.embedPng;
let checks = 0;
// Count the PNG checks that the image writer starts.
mock.module('../src/png-alpha.ts', () => ({
  ...png,
  embedPng: (...args: Parameters<typeof embedPng>) => {
    checks += 1;
    return embedPng(...args);
  },
}));
const { exportPdf } = await import('../src/index.ts');

function chunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** A 64 × 64 palette PNG whose image data stops inside the compressed stream. */
function truncatedPng(): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(64, 0);
  header.writeUInt32BE(64, 4);
  header.set([8, 3], 8);
  const rows = Buffer.alloc(64 * 65);
  for (let at = 0; at < rows.length; at += 1) rows[at] = at % 65 === 0 ? 0 : (at * 7) & 3;
  const data = deflateSync(rows);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('PLTE', Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0])),
    chunk('IDAT', data.subarray(0, data.length - 8)),
    chunk('IEND', new Uint8Array(0)),
  ]);
}

test('a refused picture used ten times is checked once', async () => {
  const files = unzipSync(
    new Uint8Array(readFileSync(new URL('../../../e2e/fixtures/images-crop.docx', import.meta.url)))
  );
  files['word/media/image.png'] = new Uint8Array(truncatedPng());
  const xml = strFromU8(files['word/document.xml']!);
  const picture = xml.match(/<w:p>.*?<\/w:p>/)![0];
  // The same picture in ten paragraphs, two with a brightness change of their own.
  const bright = picture.replace(
    /<a:blip r:embed="([^"]+)"><\/a:blip>/,
    '<a:blip r:embed="$1"><a:lum bright="30000"/></a:blip>'
  );
  expect(bright).not.toBe(picture);
  files['word/document.xml'] = strToU8(xml.replace(picture, picture.repeat(8) + bright.repeat(2)));
  checks = 0;
  const result = await exportPdf(zipSync(files), {
    useSystemFonts: false,
    fidelityPolicy: 'best-effort',
  });
  expect(checks).toBe(1);
  // Each page that uses the picture reports it.
  expect(result.diagnostics.length).toBeGreaterThan(0);
  for (const diagnostic of result.diagnostics)
    expect([diagnostic.code, diagnostic.message]).toEqual([
      'drawing',
      'PNG picture could not be decoded',
    ]);
}, 20_000);
