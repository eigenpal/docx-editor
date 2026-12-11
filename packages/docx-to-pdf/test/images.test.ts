/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate';
import { PDFDocument, PDFName, PDFDict } from 'pdf-lib';
import { exportPdf, PdfFidelityError } from '../src/index.ts';

for (const fixture of ['images-crop', 'images-transform'])
  test(`${fixture} embeds the validated image once`, async () => {
    const source = new Uint8Array(
      readFileSync(new URL(`../../../e2e/fixtures/${fixture}.docx`, import.meta.url))
    );
    const result = await exportPdf(source, { useSystemFonts: false });
    expect(result.diagnostics).toEqual([]);
    const pdf = await PDFDocument.load(result.bytes);
    const resources = pdf.getPage(0).node.Resources()!;
    const images = resources.lookup(PDFName.of('XObject'), PDFDict);
    expect(images.keys()).toHaveLength(1);
  });
test('image alpha is published by Core and encoded as a PDF graphics state', async () => {
  const source = new Uint8Array(
    readFileSync(new URL('../../../e2e/fixtures/images-crop.docx', import.meta.url))
  );
  const files = unzipSync(source);
  files['word/document.xml'] = strToU8(
    strFromU8(files['word/document.xml']!).replace(
      '</a:blip>',
      '<a:alphaModFix amt="50000"/></a:blip>'
    )
  );
  const result = await exportPdf(zipSync(files), { useSystemFonts: false });
  expect(result.diagnostics).toEqual([]);
  const pdf = await PDFDocument.load(result.bytes);
  const states = pdf.getPage(0).node.Resources()!.lookup(PDFName.of('ExtGState'), PDFDict);
  expect(states.lookup(PDFName.of('Alpha50000'), PDFDict).get(PDFName.of('ca'))!.toString()).toBe(
    '0.5'
  );
});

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

/** images-crop with its picture replaced by a palette PNG whose image data stops early. */
function truncatedPictureDocx(): Uint8Array {
  const source = new Uint8Array(
    readFileSync(new URL('../../../e2e/fixtures/images-crop.docx', import.meta.url))
  );
  const files = unzipSync(source);
  files['word/media/image.png'] = new Uint8Array(truncatedPng());
  return zipSync(files);
}

const RELATIONSHIPS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** A numbered list whose level uses a picture bullet with PNG data that stops early. */
function truncatedBulletDocx(): Uint8Array {
  const source = new Uint8Array(
    readFileSync(new URL('../../../e2e/fixtures/issue-483-firstline-marker.docx', import.meta.url))
  );
  const files = unzipSync(source);
  const bullet =
    '<w:numPicBullet w:numPicBulletId="0"><w:pict><v:shape id="_x0000_i1030" type="#_x0000_t75" ' +
    'style="width:9pt;height:9pt" o:bullet="t"><v:imagedata r:id="rId1" o:title="bullet"/>' +
    '</v:shape></w:pict></w:numPicBullet>';
  const numbering = strFromU8(files['word/numbering.xml']!);
  expect(numbering).toContain('<w:lvlText w:val="%1."/>');
  files['word/numbering.xml'] = strToU8(
    numbering
      .replace('><w:abstractNum', `>${bullet}<w:abstractNum`)
      .replace('<w:lvlText w:val="%1."/>', '<w:lvlText w:val="%1."/><w:lvlPicBulletId w:val="0"/>')
  );
  files['word/document.xml'] = strToU8(
    strFromU8(files['word/document.xml']!).replace('<w:numId w:val="0"/>', '<w:numId w:val="1"/>')
  );
  files['word/_rels/numbering.xml.rels'] = strToU8(
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      `<Relationship Id="rId1" Type="${RELATIONSHIPS}/image" Target="media/bullet.png"/>` +
      '</Relationships>'
  );
  files['word/media/bullet.png'] = new Uint8Array(truncatedPng());
  files['[Content_Types].xml'] = strToU8(
    strFromU8(files['[Content_Types].xml']!).replace(
      '<Default',
      '<Default Extension="png" ContentType="image/png"/><Default'
    )
  );
  return zipSync(files);
}

for (const fidelityPolicy of ['strict', 'best-effort'] as const)
  test(`a ${fidelityPolicy} export draws a picture bullet with bad PNG data as its level text`, async () => {
    const result = await exportPdf(truncatedBulletDocx(), {
      useSystemFonts: false,
      fidelityPolicy,
    });
    expect(result.diagnostics.length).toBeGreaterThan(0);
    for (const diagnostic of result.diagnostics)
      expect([diagnostic.code, diagnostic.severity, diagnostic.message]).toEqual([
        'list-picture-bullet',
        'information',
        'Picture bullet drawn as its level text (PNG picture could not be decoded)',
      ]);
  }, 20_000);

test('a picture whose PNG data stops early is left out and reported', async () => {
  const result = await exportPdf(truncatedPictureDocx(), {
    useSystemFonts: false,
    fidelityPolicy: 'best-effort',
  });
  expect(result.diagnostics.map((d) => [d.code, d.message])).toEqual([
    ['drawing', 'PNG picture could not be decoded'],
  ]);
}, 10_000);

test('a strict export refuses a picture whose PNG data stops early', async () => {
  await expect(
    exportPdf(truncatedPictureDocx(), { useSystemFonts: false, fidelityPolicy: 'strict' })
  ).rejects.toBeInstanceOf(PdfFidelityError);
}, 10_000);
