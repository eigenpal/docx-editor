/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { describe, expect, test } from 'bun:test';
import { PDFDocument } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { exportPdf, PdfDocumentOpenError, PdfFidelityError } from '../src/index.ts';
import { PDF_PRODUCER } from '../src/export-pdf.ts';
import { docx, paragraph } from './fixture.ts';

describe('exact PDF export', () => {
  test('the Producer names the converter release', async () => {
    const result = await exportPdf(docx(paragraph('Hello')), { useSystemFonts: false });
    const doc = await PDFDocument.load(result.bytes, { updateMetadata: false });
    expect(doc.getProducer()).toBe(PDF_PRODUCER);
    // A run from source has no inlined version; the build inlines the package version.
    expect(PDF_PRODUCER).toBe('EigenPal docx-editor.dev source');
    expect(doc.getCreator()).toBe('docx-editor.dev');
  });
  test('strict text export embeds glyphs with extractable Unicode', async () => {
    const result = await exportPdf(docx(paragraph('Hello office café!')), {
      fidelityPolicy: 'strict',
      useSystemFonts: false,
    });
    expect(result.diagnostics).toEqual([]);
    const pdf = await getDocument({ data: result.bytes.slice(), useSystemFonts: false }).promise;
    try {
      expect(pdf.numPages).toBe(1);
      const text = await (await pdf.getPage(1)).getTextContent();
      expect(
        text.items
          .filter((i) => 'str' in i)
          .map((i) => ('str' in i ? i.str : ''))
          .join('')
      ).toBe('Hello office café!');
    } finally {
      await pdf.loadingTask.destroy();
    }
    const parsed = await PDFDocument.load(result.bytes);
    expect(parsed.getPageCount()).toBe(1);
  });
  test('deterministic bytes and invalid document errors', async () => {
    const input = docx(paragraph('Repeatable'));
    const a = await exportPdf(input, { useSystemFonts: false }),
      b = await exportPdf(input, { useSystemFonts: false });
    expect(a.bytes).toEqual(b.bytes);
    await expect(exportPdf(new Uint8Array([1, 2, 3]))).rejects.toBeInstanceOf(PdfDocumentOpenError);
  });
  test('compression worker counts preserve page order and PDF bytes', async () => {
    const input = docx(
      Array.from({ length: 10 }, (_, index) => {
        const pageBreak = index ? '<w:pPr><w:pageBreakBefore/></w:pPr>' : '';
        const text = ('Page ' + index + ' ').repeat(index * 9 + 1);
        return `<w:p>${pageBreak}<w:r><w:t>${text}</w:t></w:r></w:p>`;
      }).join('')
    );
    const original = process.env.UV_THREADPOOL_SIZE;
    try {
      process.env.UV_THREADPOOL_SIZE = '1';
      const serial = await exportPdf(input, { useSystemFonts: false });
      expect(serial.pageCount).toBe(10);
      process.env.UV_THREADPOOL_SIZE = '8';
      const parallel = await exportPdf(input, { useSystemFonts: false });
      expect(parallel.bytes).toEqual(serial.bytes);
      expect(parallel.diagnostics).toEqual(serial.diagnostics);
    } finally {
      if (original === undefined) delete process.env.UV_THREADPOOL_SIZE;
      else process.env.UV_THREADPOOL_SIZE = original;
    }
  });
  test('legacy bullet markers draw their own face and still extract as Unicode', async () => {
    const levels = [
      ['Symbol', '\uF0B7'],
      ['Wingdings', '\uF0A7'],
    ];
    const input = docx(
      levels
        .map(
          (_, level) =>
            `<w:p><w:pPr><w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Item ${level}</w:t></w:r></w:p>`
        )
        .join(''),
      {
        'word/_rels/document.xml.rels':
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="numbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>',
        'word/numbering.xml': `<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="1">${levels.map(([family, glyph], level) => `<w:lvl w:ilvl="${level}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="${glyph}"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/></w:rPr></w:lvl>`).join('')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>`,
      }
    );
    const result = await exportPdf(input, { useSystemFonts: false });
    expect(
      result.diagnostics.filter(
        (entry) => entry.code !== 'incomplete-font' || entry.severity !== 'information'
      )
    ).toEqual([]);
    const pdf = await getDocument({ data: result.bytes.slice(), useSystemFonts: false }).promise;
    try {
      const text = await (await pdf.getPage(1)).getTextContent();
      const content = text.items.flatMap((item) => ('str' in item ? [item.str] : [])).join('');
      expect(content).toContain('•');
      expect(content).toContain('▪');
      expect(content).toContain('Item 0');
      expect(content).toContain('Item 1');
    } finally {
      await pdf.loadingTask.destroy();
    }
  });
  test('abort and output limit', async () => {
    await expect(
      exportPdf(docx(paragraph('Test')), { signal: AbortSignal.abort(), useSystemFonts: false })
    ).rejects.toMatchObject({ code: 'aborted' });
    await expect(
      exportPdf(docx(paragraph('Test')), { maxOutputBytes: 100, useSystemFonts: false })
    ).rejects.toThrow('maxOutputBytes');
    await expect(
      exportPdf(docx(paragraph('Test')), { timeoutMs: 1, useSystemFonts: false })
    ).rejects.toMatchObject({
      code: 'timedOut',
    });
    expect(
      (await exportPdf(docx(paragraph('Recovered')), { useSystemFonts: false })).pageCount
    ).toBe(1);
  });
  test('unsupported formatting refuses strict output', async () => {
    const input = docx(paragraph('Underlined', '<w:rPr><w:u w:val="unsupported"/></w:rPr>'));
    await expect(
      exportPdf(input, { fidelityPolicy: 'strict', useSystemFonts: false })
    ).rejects.toBeInstanceOf(PdfFidelityError);
    expect(
      (await exportPdf(input, { fidelityPolicy: 'best-effort', useSystemFonts: false })).diagnostics
        .length
    ).toBeGreaterThan(0);
  });
});

test('strict fidelity refuses missing glyphs after optional font execution rejection', async () => {
  const { readFileSync } = await import('node:fs');
  const { createFontSource } = await import('@docx-editor.dev/core/editor');
  const data = new Uint8Array(
    readFileSync(
      new URL('../../core/src/layout/__tests__/fixtures/fonts/DejaVuSans.ttf', import.meta.url)
    )
  );
  const { PDF_MAX_SHAPING_FONT_BYTES } = await import('../src/open-session.ts');
  const oversized = new Uint8Array(PDF_MAX_SHAPING_FONT_BYTES + 1);
  oversized.set(data);
  const family = 'Optional oversized fallback';
  const rejected = createFontSource(oversized, { family, weight: 400, style: 'normal' });
  if ('failure' in rejected) throw new Error(JSON.stringify(rejected.failure));
  const base = createFontSource(data, { family: 'DejaVu Sans', weight: 400, style: 'normal' });
  if ('failure' in base) throw new Error(JSON.stringify(base.failure));
  const input = docx(
    paragraph(
      'नमस्ते',
      '<w:rPr><w:rFonts w:ascii="DejaVu Sans" w:hAnsi="DejaVu Sans" w:cs="DejaVu Sans"/></w:rPr>'
    )
  );
  const options = {
    fonts: { sources: [base.source, rejected.source] },
    glyphFallbacks: [{ family, weight: 400, style: 'normal' as const }],
    useSystemFonts: false,
  };
  await expect(exportPdf(input, { ...options, fidelityPolicy: 'strict' })).rejects.toBeInstanceOf(
    PdfFidelityError
  );
  const result = await exportPdf(input, { ...options, fidelityPolicy: 'best-effort' });
  expect(result.diagnostics.some((entry) => entry.code === 'font-origin-failed')).toBe(true);
  expect(
    result.diagnostics.some(
      (entry) => entry.code === 'missing-glyph' || entry.code === 'unshaped-text'
    )
  ).toBe(true);
});

test('an uncovered symbol byte still reports an error when the adjacent box has a fallback', async () => {
  const bytes = docx(paragraph('X\uf071YZ☒'));
  const options = { useSystemFonts: false };
  await expect(exportPdf(bytes, { ...options, fidelityPolicy: 'strict' })).rejects.toBeInstanceOf(
    PdfFidelityError
  );
  const result = await exportPdf(bytes, { ...options, fidelityPolicy: 'best-effort' });
  const failures = result.diagnostics.filter((entry) => entry.code === 'missing-glyph');
  expect(failures).toHaveLength(1);
  const pdf = await getDocument({ data: result.bytes.slice(), useSystemFonts: false }).promise;
  try {
    const text = await (await pdf.getPage(1)).getTextContent();
    const content = text.items.flatMap((item) => ('str' in item ? [item.str] : [])).join('');
    expect(content.replaceAll(' ', '')).toBe('XYZ☒');
  } finally {
    await pdf.loadingTask.destroy();
  }
});
