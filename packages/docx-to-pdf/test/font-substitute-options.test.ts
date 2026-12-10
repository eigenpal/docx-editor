/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The `substitute` option of `customFonts()` in PDF conversion: the same font source as in the
// editor draws the same faces, and its `match` decides the diagnostics and the strict policy.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { customFonts, type FontSubstituteTarget } from '@docx-editor.dev/core/editor';
import { exportPdf } from '../src/index.ts';
import { docx, paragraph } from './fixture.ts';

const fixture = (name: string) =>
  new Uint8Array(
    readFileSync(new URL(`../../core/src/layout/__tests__/fixtures/fonts/${name}`, import.meta.url))
  );
const regular = fixture('DejaVuSans.ttf');
const bold = fixture('DejaVuSans-Bold.ttf');
const fetcher = ((input: RequestInfo | URL) =>
  Promise.resolve(
    new Response((String(input).includes('700') ? bold : regular).slice())
  )) as typeof fetch;
const brand = (substitute: Record<string, FontSubstituteTarget>) =>
  customFonts({
    sources: [
      {
        url: 'https://fonts.test/Brand-400.ttf',
        family: 'Brand Sans',
        weight: 400,
        style: 'normal',
      },
      {
        url: 'https://fonts.test/Brand-700.ttf',
        family: 'Brand Sans',
        weight: 700,
        style: 'normal',
      },
    ],
    substitute,
    fetcher,
  });
const document = (family: string) =>
  docx(
    paragraph('Plain text', `<w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/></w:rPr>`) +
      paragraph(
        'Italic text',
        `<w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:i/></w:rPr>`
      )
  );

test('a metric substitute for a family that no rule knows passes strict export', async () => {
  const result = await exportPdf(document('Acme Sans Legacy'), {
    fonts: brand({ 'Acme Sans Legacy': 'Brand Sans' }),
    useSystemFonts: false,
    fidelityPolicy: 'strict',
  });
  expect(result.diagnostics.filter((entry) => entry.code === 'font-substitution')).toEqual([]);
  const family = result.fontResolution!.families.find((one) => one.family === 'Acme Sans Legacy')!;
  // Every face, italic included, draws in the listed family, as in the editor. No italic face
  // is listed, so the italic faces are synthesized styles and the coverage is partial.
  expect(family.faces.map((face) => face.sourceFamily)).toEqual(Array(4).fill('Brand Sans'));
  expect(family.coverage).toBe('partial');
  expect(result.diagnostics.map((entry) => [entry.code, entry.severity])).toEqual([
    ['incomplete-font', 'information'],
  ]);
});

test('a bold drawn from the only listed regular face is a synthesized style', async () => {
  const regularOnly = customFonts({
    sources: [
      {
        url: 'https://fonts.test/Brand-400.ttf',
        family: 'Brand Sans',
        weight: 400,
        style: 'normal',
      },
    ],
    substitute: { 'Acme Sans Legacy': 'Brand Sans' },
    fetcher,
  });
  const bold = docx(
    paragraph(
      'Bold text',
      '<w:rPr><w:rFonts w:ascii="Acme Sans Legacy" w:hAnsi="Acme Sans Legacy"/><w:b/></w:rPr>'
    )
  );
  await expect(
    exportPdf(bold, { fonts: regularOnly, useSystemFonts: false, fontPolicy: 'strict' })
  ).rejects.toThrow(/incomplete families: Acme Sans Legacy/);
});

test('a similar substitute keeps its match in the report and refuses strict export', async () => {
  const options = { fonts: brand({ Georgia: { family: 'Brand Sans', match: 'similar' } }) };
  await expect(
    exportPdf(document('Georgia'), { ...options, useSystemFonts: false, fidelityPolicy: 'strict' })
  ).rejects.toMatchObject({ name: 'PdfFidelityError' });
  const result = await exportPdf(document('Georgia'), {
    ...options,
    useSystemFonts: false,
    fidelityPolicy: 'best-effort',
  });
  expect(result.diagnostics.map((entry) => [entry.code, entry.message])).toEqual([
    [
      'font-substitution',
      'Georgia is drawn in Brand Sans, a face with other widths; line and page breaks can differ',
    ],
  ]);
  const family = result.fontResolution!.families.find((one) => one.family === 'Georgia')!;
  expect(family.coverage).toBe('none');
  expect(family.faces.map((face) => face.substitution?.match)).toEqual(Array(4).fill('similar'));
});
