import { expect, spyOn, test } from 'bun:test';
import { googleFonts } from '../../packages/fonts/src/google-fonts.ts';
import { exportMarkdown, exportMarkdownFrom } from '../../packages/docx-to-markdown/src/index.ts';
import {
  exportPdf,
  exportPdfFrom,
  openDocumentForExport,
  warmUpPdfExport,
} from '../../packages/docx-to-pdf/src/index.ts';
import { docx, paragraph } from '../../packages/docx-to-pdf/test/fixture.ts';

const sample = (family: string) =>
  docx(paragraph('Hello', `<w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/></w:rPr>`));
const input = sample('Calibri');
const local = { useSystemFonts: false };

for (const [format, convert] of [
  ['pdf', exportPdf],
  ['markdown', exportMarkdown],
] as const) {
  test(`${format} warns once for substitutes and still reports a later unavailable family`, async () => {
    using warn = spyOn(console, 'warn').mockImplementation(() => {});
    using error = spyOn(console, 'error').mockImplementation(() => {});
    const defaults = format === 'pdf' ? local : {};
    if (format === 'pdf') await warmUpPdfExport(local);
    await expect(convert(new Uint8Array([1]), defaults)).rejects.toThrow();
    // Core also checks Calibri and substitutes Carlito for it. Only Carlito was requested.
    const directMatch = await convert(sample('Carlito'), defaults);
    expect(directMatch.fontResolution?.requestedFamilies).toEqual(['Carlito']);
    expect(directMatch.fontResolution?.families[0]?.faces[0]?.via).toBe('direct');
    let requests = 0;
    const fallbackFonts = googleFonts({
      fetcher: async () => {
        requests++;
        return new Response(null, { status: 404 });
      },
    });
    await convert(input, { ...defaults, fallbackFonts });
    expect(requests).toBe(0);
    await convert(sample('Roboto'), { ...defaults, fallbackFonts });
    expect(requests).toBeGreaterThan(0);
    const logs = (spy: typeof warn) =>
      spy.mock.calls.flat().filter((item) => String(item).startsWith(`[docx-to-${format}]`));
    expect(logs(warn)).toEqual([]);
    expect(logs(error)).toEqual([]);
    // Exercise system discovery before the packaged-only call consumes the one-time warning.
    if (format === 'pdf') {
      const opened = await openDocumentForExport(input);
      if (!opened.ok) throw new Error(opened.reason);
      try {
        const markdown = await exportMarkdownFrom(opened.session);
        const pdf = await exportPdfFrom(opened.session);
        expect(markdown.fontResolution).toBe(pdf.fontResolution);
        expect(markdown.pages.length).toBe(pdf.pageCount);
        const direct = pdf.fontResolution.families.every(
          (family) =>
            family.coverage === 'complete' && family.faces.every((face) => face.via === 'direct')
        );
        expect(logs(error)).toEqual([]);
        expect(logs(warn)).toHaveLength(direct ? 0 : 1);
        const explicit = await exportPdf(input, { useSystemFonts: true });
        expect(explicit.fontResolution.families).toEqual(pdf.fontResolution.families);
      } finally {
        opened.session.dispose();
      }
    }
    const result = await convert(input, { ...defaults, fonts: [], fallbackFonts: [] });
    expect(result.fontResolution?.families[0]?.faces[0]?.sourceFamily).toBe('Carlito');
    await convert(input, defaults);
    expect(logs(warn)).toHaveLength(1);
    expect(logs(warn)[0]).toContain('fallbackFonts: googleFonts()');
    expect(logs(error)).toEqual([]);
    const missing = sample('Missing Private Family');
    await convert(missing, defaults);
    await convert(missing, defaults);
    expect(logs(error)).toHaveLength(1);
    expect(logs(error)[0]).toContain('result.fontResolution');
    expect(logs(error)[0]).not.toContain('Private');
  });
}

test('PDF reports missing glyphs once per affected output even after a setup warning', async () => {
  using error = spyOn(console, 'error').mockImplementation(() => {});
  const missing = docx(paragraph('Private text \u{10fffd}') + paragraph('More text \u{10fffd}'));
  const options = { ...local, glyphFallbacks: [] };
  await expect(exportPdf(missing, { ...options, fidelityPolicy: 'strict' })).rejects.toThrow();
  expect(error).not.toHaveBeenCalled();
  for (let i = 1; i <= 2; i++) {
    const pdf = await exportPdf(missing, options);
    expect(pdf.diagnostics.some((item) => item.code === 'missing-glyph')).toBe(true);
    expect(error).toHaveBeenCalledTimes(i);
    expect(error.mock.calls[i - 1]?.[0]).toContain('missing-glyph');
    expect(error.mock.calls[i - 1]?.[0]).not.toContain('Private');
  }
});
