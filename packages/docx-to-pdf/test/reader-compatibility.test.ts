/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { fixtureEmojiFonts } from './emoji-fixture.ts';
import { expect, test } from 'bun:test';
import { PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { exportPdf, PdfFidelityError } from '../src/index.ts';
import { docx, paragraph } from './fixture.ts';

async function read(body: string) {
  const result = await exportPdf(docx(body), {
    useSystemFonts: false,
    fallbackFonts: fixtureEmojiFonts,
  });
  const parsed = await PDFDocument.load(result.bytes);
  const operators = parsed.context
    .enumerateIndirectObjects()
    .flatMap(([, obj]) =>
      obj instanceof PDFRawStream
        ? [new TextDecoder().decode(decodePDFRawStream(obj).decode())]
        : []
    )
    .filter((s) => s.includes(' Tm '))
    .join('\n');
  const pdf = await getDocument({ data: result.bytes.slice(), useSystemFonts: false }).promise;
  try {
    const content = await (await pdf.getPage(1)).getTextContent();
    const text = content.items.map((item) => ('str' in item ? item.str : '')).join('');
    return { operators, text, diagnostics: result.diagnostics };
  } finally {
    await pdf.loadingTask.destroy();
  }
}

test.each(['\u0378', '\uf071'])(
  'a missing glyph preserves adjacent text and reports the gap (case %#)',
  async (missing) => {
    const body = paragraph('Before' + missing + 'After');
    const { text, operators, diagnostics } = await read(body);
    expect(diagnostics.some((d) => d.code === 'missing-glyph')).toBe(true);
    expect(text.replace(/\s/g, '')).toBe('BeforeAfter');
    expect(operators).not.toContain('/ActualText');
    await expect(
      exportPdf(docx(body), { useSystemFonts: false, fidelityPolicy: 'strict' })
    ).rejects.toBeInstanceOf(PdfFidelityError);
  }
);

test('PDFium can read supplementary emoji from ToUnicode without a surrogate ActualText override', async () => {
  const { operators, text } = await read(paragraph('ABC ✅ ❤️ 😀 🧑‍💻 XYZ'));
  expect(text).toContain('😀');
  expect(text).toContain('🧑‍💻');
  expect(operators).toContain('3 Tr');
  expect(operators.toLowerCase()).not.toContain('d83dde00');
});

const rtl = (runs: string) => '<w:p><w:pPr><w:bidi/></w:pPr>' + runs + '</w:p>';
const run = (text: string, style = '') =>
  `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:rtl/>${style}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;

test('plain RTL words share a text object, while a new line or fill starts another', async () => {
  const arabic = 'مرحبا بالعالم الحقيقي';
  const hebrew = 'שלום עולם יפה';
  const { operators, text } = await read(rtl(run(arabic)) + rtl(run(hebrew)));
  expect(text).toContain(arabic);
  expect(text).toContain(hebrew);
  expect(operators.match(/^BT$/gm)).toHaveLength(2);
  expect(operators.match(/^ET$/gm)).toHaveLength(2);
  expect(operators.match(/ Tm /g)!.length).toBeGreaterThan(2);
  const changed = await read(rtl(run('שלום ') + run('עולם', '<w:color w:val="FF0000"/>')));
  expect(changed.operators.match(/^BT$/gm)).toHaveLength(2);
  expect(changed.operators.match(/^ET$/gm)).toHaveLength(2);
});
