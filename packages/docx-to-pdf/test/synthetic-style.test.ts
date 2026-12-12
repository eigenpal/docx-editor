/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { exportPdf } from '../src/index.ts';
import { glyphPositions } from './glyph-positions.ts';
import { formatDefaultsDocx as docx } from './fixture.ts';

async function contentStreams(bytes: Uint8Array): Promise<string> {
  const pdf = await PDFDocument.load(bytes);
  return pdf.context
    .enumerateIndirectObjects()
    .flatMap(([, object]) =>
      object instanceof PDFRawStream
        ? [new TextDecoder().decode(decodePDFRawStream(object).decode())]
        : []
    )
    .filter((stream) => stream.includes(' Tm '))
    .join('\n');
}

async function extracted(bytes: Uint8Array): Promise<string> {
  const pdf = await getDocument({ data: bytes.slice(), useSystemFonts: false }).promise;
  try {
    const content = await (await pdf.getPage(1)).getTextContent();
    return content.items.map((item) => ('str' in item ? item.str : '')).join('');
  } finally {
    await pdf.loadingTask.destroy();
  }
}

// Arabic in Arial: the packaged fallback is the single-weight Noto Sans Arabic Regular.
// A `w:rtl` run takes bold and italic from `w:bCs` and `w:iCs`.
const arabic = (rPr: string) =>
  docx(
    `<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>${rPr}<w:sz w:val="20"/><w:rtl/></w:rPr><w:t>مرحبا بالعالم</w:t></w:r></w:p>`
  );
const exported = (input: Uint8Array) => exportPdf(input, { useSystemFonts: false });

test('bold in a single-weight face is stroked, and each inked glyph advances 1/50 em further', async () => {
  const [regular, bold] = await Promise.all([
    exported(arabic('')),
    exported(arabic('<w:b/><w:bCs/>')),
  ]);
  const stream = await contentStreams(bold.bytes);
  // Bold at 10pt (10.08 on the grid) draws with `1.34 w` in 0.24pt units: 0.3216pt.
  expect(stream).toContain('0.3216 w 2 Tr');
  expect(stream).toMatch(/0 0 0 RG/);
  expect(stream).toMatch(/1 0 0 0\.980392 [\d.]+ [\d.]+ Tm/);
  expect(await contentStreams(regular.bytes)).not.toContain('2 Tr');
  // Each step between glyphs of one word grows by 1/50 of the 10.08pt grid size. The one
  // step across the space differs: right alignment moves the first word by the second's growth.
  const steps = (positions: number[]) => positions.slice(1).map((x, i) => x - positions[i]!);
  const [plain, heavy] = [
    steps(await glyphPositions(regular.bytes, true)),
    steps(await glyphPositions(bold.bytes, true)),
  ];
  expect(plain).toHaveLength(11);
  expect(heavy).toHaveLength(plain.length);
  const grown = heavy.filter((step, i) => Math.abs(step - plain[i]! - 10.08 / 50) < 0.005);
  expect(grown).toHaveLength(plain.length - 1);
  expect(await extracted(bold.bytes)).toBe(await extracted(regular.bytes));
});

test('italic in an upright face is skewed', async () => {
  const [regular, italic] = await Promise.all([
    exported(arabic('')),
    exported(arabic('<w:i/><w:iCs/>')),
  ]);
  expect(await contentStreams(italic.bytes)).toMatch(/1 0 0\.339844 1 [\d.]+ [\d.]+ Tm/);
  expect(await glyphPositions(italic.bytes)).toEqual(await glyphPositions(regular.bytes));
  expect(await extracted(italic.bytes)).toBe(await extracted(regular.bytes));
});

test('a real bold or italic face draws as it is', async () => {
  // Arial bold italic resolves to Liberation Sans Bold Italic, which has both.
  const result = await exported(
    docx(
      '<w:p><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:b/><w:i/></w:rPr><w:t>Bold italic</w:t></w:r></w:p>'
    )
  );
  const stream = await contentStreams(result.bytes);
  expect(stream).not.toContain('2 Tr');
  expect(stream).not.toMatch(/ 0\.339844 /);
  expect(await extracted(result.bytes)).toBe('Bold italic');
});
