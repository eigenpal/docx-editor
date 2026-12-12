/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A face that a font source declares but fails to load is missing in the PDF too.
//
// The source declares a family at 400 and 700, and only the 700 file loads. Bold (`w:b`,
// `CT_OnOff`, ECMA-376 Part 1, §17.3.2.1) selects the bold face, and a run without it uses the
// regular face. So regular text must not draw in the bold face: it takes the fallback face of
// the family's class, which a strict export refuses and a best-effort export reports.

import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { strToU8, zipSync } from 'fflate';
import { PdfFidelityError, createFontSource, exportPdf } from '../src/index.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const boldBytes = new Uint8Array(
  readFileSync(
    new URL('../../core/src/layout/__tests__/fixtures/fonts/DejaVuSans-Bold.ttf', import.meta.url)
  )
);

function brandDocument(): Uint8Array {
  const run = (text: string, bold: boolean) =>
    `<w:p><w:r><w:rPr><w:rFonts w:ascii="Brand Sans" w:hAnsi="Brand Sans"/>${bold ? '<w:b/>' : ''}</w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="r" Type="${OD}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${run('Regular text', false)}${run('Bold text', true)}</w:body></w:document>`
    ),
  });
}

/** A font source that declares Brand Sans at 400 and 700. With `failed`, the 400 file did not load. */
function brandFonts(failed: boolean) {
  const bold = createFontSource(boldBytes, { family: 'Brand Sans', weight: 700, style: 'normal' });
  if ('failure' in bold) throw new Error('fixture font did not load');
  return {
    sources: [bold.source],
    // The shape of a `loadFonts` failure.
    failures: failed
      ? [
          {
            url: 'https://fonts.example.test/brand-regular.ttf',
            request: { family: 'Brand Sans', weight: 400, style: 'normal' },
            reason: 'httpError',
            status: 404,
          },
        ]
      : [],
  };
}

async function brandFaces(failed: boolean) {
  const result = await exportPdf(brandDocument(), {
    fonts: brandFonts(failed),
    useSystemFonts: false,
    fidelityPolicy: 'best-effort',
  });
  const family = result.fontResolution?.families.find((one) => one.family === 'Brand Sans');
  const drawnIn = (weight: number) =>
    family?.faces.find((face) => face.weight === weight && face.style === 'normal')?.sourceFamily;
  return { regular: drawnIn(400), bold: drawnIn(700), diagnostics: result.diagnostics };
}

test('a failed regular face does not draw regular text in the bold face', async () => {
  const { regular, bold, diagnostics } = await brandFaces(true);
  expect(bold).toBe('Brand Sans');
  expect(regular).toBe('Liberation Sans');
  expect(diagnostics.map((one) => one.code)).toContain('font-substitution');
});

test('a strict export refuses a failed face instead of drawing another font', async () => {
  const strict = exportPdf(brandDocument(), {
    fonts: brandFonts(true),
    useSystemFonts: false,
    fidelityPolicy: 'strict',
  });
  await expect(strict).rejects.toBeInstanceOf(PdfFidelityError);
});

test('a family that declares only its bold face still draws regular text from it', async () => {
  const { regular, bold } = await brandFaces(false);
  expect(bold).toBe('Brand Sans');
  expect(regular).toBe('Brand Sans');
});

test('text in a face whose substitute failed to load stays in the PDF', async () => {
  // The document names Brand Sans. The source serves it from Brand File, whose 400 file failed.
  const bold = createFontSource(boldBytes, { family: 'Brand File', weight: 700, style: 'normal' });
  if ('failure' in bold) throw new Error('fixture font did not load');
  const fonts = {
    sources: [bold.source],
    substitutions: [400, 700].map((weight) => ({
      from: { family: 'Brand Sans', weight, style: 'normal' as const },
      to: { family: 'Brand File', weight, style: 'normal' as const },
    })),
    failures: [
      {
        url: 'https://fonts.example.test/brand-regular.ttf',
        request: { family: 'Brand File', weight: 400, style: 'normal' },
        reason: 'httpError',
        status: 404,
      },
    ],
  };
  const result = await exportPdf(brandDocument(), {
    fonts,
    useSystemFonts: false,
    fidelityPolicy: 'best-effort',
  });
  const faces = result.fontResolution?.families.find((one) => one.family === 'Brand Sans')?.faces;
  const drawnIn = (weight: number) =>
    faces?.find((face) => face.weight === weight && face.style === 'normal')?.sourceFamily;
  expect(drawnIn(700)).toBe('Brand File');
  expect(drawnIn(400)).toBe('Liberation Sans');
  // A span without a face is left out of the page and reported as `unshaped-text`.
  expect(result.diagnostics.map((one) => one.code)).not.toContain('unshaped-text');
});
