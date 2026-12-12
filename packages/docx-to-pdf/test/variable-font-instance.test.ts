/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A variable face embeds the static instance that layout shaped: `wght` at the source weight.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { create, type FontkitFont } from 'fontkit';
import { PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createFontSource } from '@docx-editor.dev/core/editor';
import { exportPdf } from '../src/index.ts';
import { instanceWeight, staticFontInstance } from '../src/variable-font-instance.ts';
import { docx } from './fixture.ts';

// Synthetic face: rectangles, `wght` 100 to 900, default 100. A letter advances 500 units at
// 100, 650 at 400, and 800 at 700, on a 1000-unit em.
const variable = new Uint8Array(
  readFileSync(
    new URL('../../core/src/layout/__tests__/fixtures/fonts/variable-weight.ttf', import.meta.url)
  )
);

function openFont(bytes: Buffer): FontkitFont {
  const font = create(bytes);
  if (!('createSubset' in font)) throw new Error('not a single face');
  return font;
}

function source(weight: number) {
  const created = createFontSource(variable, { family: 'Var Sans', weight, style: 'normal' });
  if ('failure' in created) throw new Error(JSON.stringify(created.failure));
  return created.source;
}

const paragraphs = (...runs: string[]) =>
  docx(
    runs
      .map(
        (rPr) =>
          `<w:p><w:r><w:rPr><w:rFonts w:ascii="Var Sans" w:hAnsi="Var Sans"/>${rPr}</w:rPr><w:t>ab</w:t></w:r></w:p>`
      )
      .join('')
  );

/** The widest glyph advance of each embedded font program, in font units. */
async function embeddedAdvances(bytes: Uint8Array): Promise<number[]> {
  const pdf = await PDFDocument.load(bytes);
  const advances: number[] = [];
  for (const [, object] of pdf.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    if (!object.dict.has(PDFName.of('Length1'))) continue;
    const font = openFont(Buffer.from(decodePDFRawStream(object).decode()));
    let widest = 0;
    for (let id = 0; id < font.numGlyphs; id++)
      widest = Math.max(widest, font.getGlyph(id).advanceWidth);
    advances.push(widest);
  }
  return advances.sort((a, b) => a - b);
}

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

test('the instancer pins wght, keeps every glyph, and drops the variation data', () => {
  const face = openFont(Buffer.from(variable));
  for (const [weight, advance] of [
    [100, 500],
    [400, 650],
    [700, 800],
  ] as const) {
    const instance = openFont(Buffer.from(staticFontInstance(variable, 0, weight)));
    expect(Object.keys(instance.variationAxes ?? {})).toEqual([]);
    expect(instance.numGlyphs).toBe(face.numGlyphs);
    expect(instance.glyphForCodePoint(0x61).id).toBe(face.glyphForCodePoint(0x61).id);
    expect(instance.glyphForCodePoint(0x61).advanceWidth).toBe(advance);
  }
  expect(instanceWeight(face.variationAxes, 700)).toBe(700);
  expect(instanceWeight(face.variationAxes, 50)).toBe(100);
  expect(instanceWeight({}, 700)).toBeUndefined();
});

test('the instancer refuses bytes that are not a face', () => {
  expect(() => staticFontInstance(new Uint8Array(64), 0, 400)).toThrow(
    'The variable font could not be instanced'
  );
});

test('a variable face declared at 400 and 700 embeds one instance per weight', async () => {
  const result = await exportPdf(paragraphs('', '<w:b/>'), {
    useSystemFonts: false,
    fidelityPolicy: 'best-effort',
    fonts: { sources: [source(400), source(700)] },
  });
  const codes = result.diagnostics.map(({ code }) => code);
  expect(codes).not.toContain('font-embedding');
  expect(codes).not.toContain('unshaped-text');
  expect(await extracted(result.bytes)).toBe('abab');
  expect(await embeddedAdvances(result.bytes)).toEqual([650, 800]);
  // The 700 instance is a real bold: no synthesized stroke.
  expect(await contentStreams(result.bytes)).not.toContain('2 Tr');
});

test('a variable face declared at 400 only draws bold as its 400 instance with synthesized bold', async () => {
  const result = await exportPdf(paragraphs('<w:b/>'), {
    useSystemFonts: false,
    fidelityPolicy: 'best-effort',
    fonts: { sources: [source(400)] },
  });
  expect(result.diagnostics.map(({ code }) => code)).not.toContain('font-embedding');
  expect(await extracted(result.bytes)).toBe('ab');
  expect(await embeddedAdvances(result.bytes)).toEqual([650]);
  expect(await contentStreams(result.bytes)).toContain('2 Tr');
});
