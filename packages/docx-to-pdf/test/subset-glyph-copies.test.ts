/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { create, type FontkitFont } from 'fontkit';
import {
  PDFNumber,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  decodePDFRawStream,
} from 'pdf-lib';
import type { ExportAdmittedFontFace } from '@docx-editor.dev/core/export';
import {
  GLYPH_FALLBACK_FAMILIES,
  SYMBOL_STAND_IN_FAMILY,
  sha256FontBytes,
  standInLineBox,
} from '@docx-editor.dev/core/layout';
import { Work } from '../src/context.ts';
import { EmbeddedFace } from '../src/fonts.ts';
import { exportPdf } from '../src/index.ts';
import { docx } from './fixture.ts';
import { glyphPositions } from './glyph-positions.ts';

function subsetMetrics(pdf: PDFDocument, glyphIds: number[]) {
  return pdf.context.enumerateIndirectObjects().flatMap(([, entry]) => {
    if (!(entry instanceof PDFDict) || !entry.has(PDFName.of('FontFile2'))) return [];
    const program = entry.lookup(PDFName.of('FontFile2'));
    if (!(program instanceof PDFRawStream)) throw new Error('Missing font program');
    const subset = create(Buffer.from(decodePDFRawStream(program).decode()));
    if (!('unitsPerEm' in subset)) throw new Error('Expected a single face');
    const scale = 1000 / subset.unitsPerEm;
    expect(entry.lookup(PDFName.of('Ascent'), PDFNumber).asNumber()).toBeCloseTo(
      subset.ascent * scale,
      4
    );
    expect(entry.lookup(PDFName.of('Descent'), PDFNumber).asNumber()).toBeCloseTo(
      subset.descent * scale,
      4
    );
    return [
      {
        ascent: subset.ascent,
        descent: subset.descent,
        advances: glyphIds.map((id) => subset.getGlyph(id).advanceWidth),
        em: subset.unitsPerEm,
      },
    ];
  });
}

test.each(['direct', 'alias'])(
  'a shared face keeps separate selection metrics with the %s request first',
  async (order) => {
    const bytes = new Uint8Array(
      readFileSync(new URL('../../fonts/assets/LiberationSans-Regular.ttf', import.meta.url))
    );
    const request = { family: 'Body', weight: 400, style: 'normal' as const };
    const from = { ...request, family: 'Helvetica' };
    const names = [request.family, from.family, from.family];
    if (order === 'alias') names.reverse();
    const paragraph = (name: string) =>
      `<w:p><w:r><w:rPr><w:rFonts w:ascii="${name}" w:hAnsi="${name}"/></w:rPr><w:t>abc</w:t></w:r></w:p>`;
    const result = await exportPdf(docx(names.map(paragraph).join('')), {
      useSystemFonts: false,
      fonts: {
        sources: [{ request, bytes, hash: sha256FontBytes(bytes), faceIndex: 0, id: 'shared' }],
        substitutions: [{ from, to: request }],
      },
    });
    const boxes = subsetMetrics(await PDFDocument.load(result.bytes), [1, 2, 3]);
    expect(boxes).toHaveLength(2);
    const [own, alias] = order === 'alias' ? boxes.reverse() : boxes;
    const source = create(Buffer.from(bytes)) as FontkitFont;
    expect(own!.ascent).toBe(source.ascent);
    expect(own!.descent).toBe(source.descent);
    expect(alias!.ascent).toBe(1577);
    expect(alias!.descent).toBe(-471);
    expect(alias!.advances).toEqual(own!.advances);
  }
);

test.each(['direct', 'fallback'])(
  'a fallback and its own face keep separate line boxes with the %s request first',
  async (order) => {
    const fallback = GLYPH_FALLBACK_FAMILIES[0]!;
    const box = standInLineBox(fallback, SYMBOL_STAND_IN_FAMILY)!;
    const run = (family: string) =>
      `<w:p><w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/></w:rPr><w:t>☐☑☒★</w:t></w:r></w:p>`;
    const names = [SYMBOL_STAND_IN_FAMILY, fallback, fallback];
    if (order === 'fallback') names.reverse();
    const result = await exportPdf(docx(names.map(run).join('')), {
      useSystemFonts: false,
    });
    const pdf = await PDFDocument.load(result.bytes);
    const boxes = subsetMetrics(pdf, [1, 2, 3, 4]);
    expect(boxes).toHaveLength(2);
    const [own, substitute] = order === 'fallback' ? boxes.reverse() : boxes;
    expect(own!.advances).toEqual([821, 821, 821, 960]);
    expect(substitute!.advances).toEqual([861, 861, 861, 960]);
    expect(substitute!.ascent).toBe(Math.round(box.baselineEm * substitute!.em));
    expect(substitute!.descent).toBe(-Math.round((box.heightEm - box.baselineEm) * substitute!.em));
    expect(substitute!.descent).not.toBe(own!.descent);
  }
);

test('ballot box advances agree with the positions of following glyphs in the PDF', async () => {
  const face = GLYPH_FALLBACK_FAMILIES[0]!;
  const body =
    `<w:p><w:r><w:rPr><w:rFonts w:ascii="${face}" w:hAnsi="${face}"/>` +
    '<w:sz w:val="24"/></w:rPr><w:t>☐☑☒★</w:t></w:r></w:p>';
  const result = await exportPdf(docx(body), { useSystemFonts: false });
  const ink = await glyphPositions(result.bytes, true);
  expect(ink).toHaveLength(4);
  for (let i = 1; i < ink.length; i++) expect(ink[i]! - ink[i - 1]!).toBeCloseTo(12 * 0.861, 2);
});

// A glyph that extracts as two different texts is listed twice in the subset. Noto Sans
// Arabic has short `loca` offsets, which address 131070 bytes of `glyf`; the face's own
// `glyf` is 122 KB, so a copy of every glyph passes the limit. The offsets must not wrap.
const bytes = new Uint8Array(
  readFileSync(new URL('../../fonts/assets/NotoSansArabic-Regular.ttf', import.meta.url))
);
const original = create(Buffer.from(bytes)) as FontkitFont;

test('glyph copies past the short loca limit keep every outline', async () => {
  const doc = await PDFDocument.create();
  const admitted = {
    bytes,
    faceIndex: 0,
    request: { family: 'Noto Sans Arabic', weight: 400, style: 'normal' },
  } as unknown as ExportAdmittedFontFace;
  const before = bytes.slice();
  const face = new EmbeddedFace(create, doc, admitted, 1);
  const glyphOfCode = new Map<string, number>();
  for (let glyph = 1; glyph < original.numGlyphs; glyph++)
    for (const text of ['a', 'b']) glyphOfCode.set(face.encode(glyph, text), glyph);
  await face.finish(new Work(new AbortController().signal));
  // Subset component IDs must never overwrite the shared face.
  expect(bytes).toEqual(before);

  const streams = doc.context
    .enumerateIndirectObjects()
    .flatMap(([, object]) => (object instanceof PDFRawStream ? [object] : []));
  const fontFile = streams.find((stream) => stream.dict.get(PDFName.of('Length1')));
  expect(doc.context.lookup(face.ref, PDFDict).get(PDFName.of('Encoding'))).toBe(
    PDFName.of('Identity-H')
  );
  const subset = create(Buffer.from(decodePDFRawStream(fontFile!).decode())) as FontkitFont & {
    loca: { offsets: number[] };
    head: { indexToLocFormat: number };
  };
  expect(subset.head.indexToLocFormat).toBe(1);
  const offsets = subset.loca.offsets;
  for (let i = 1; i < offsets.length; i++)
    expect(offsets[i]!).toBeGreaterThanOrEqual(offsets[i - 1]!);

  const outline = (font: FontkitFont, glyph: number) =>
    JSON.stringify(font.getGlyph(glyph).path.commands);
  expect(glyphOfCode.size).toBe(2 * (original.numGlyphs - 1));
  for (const [code, glyph] of glyphOfCode) {
    expect(outline(subset, parseInt(code, 16))).toBe(outline(original, glyph));
  }
});

test('a full TrueType face can reuse an outline without reusing its text or width entry', async () => {
  const doc = await PDFDocument.create();
  const face = new EmbeddedFace(
    create,
    doc,
    {
      bytes,
      faceIndex: 0,
      request: { family: 'Noto Sans Arabic', weight: 400, style: 'normal' },
    } as unknown as ExportAdmittedFontFace,
    1
  );
  // Exercise the composite glyph reserve without allocating a 65,535-glyph fixture.
  Object.defineProperty(face, 'glyphCount', { value: 65535 });
  const one = original.glyphForCodePoint(0x0628).id;
  const two = original.glyphForCodePoint(0x0020).id;
  expect(face.encode(one, 'a')).toBe('0001');
  expect(face.encode(one, 'b')).toBe('0002');
  expect(face.encode(two, ' ')).toBe('0003');
  expect(face.encode(one, 'b')).toBe('0002');
  await face.finish(new Work(new AbortController().signal));
  const font = doc.context.lookup(face.ref, PDFDict);
  expect(font.get(PDFName.of('Encoding'))).toBe(PDFName.of('Identity-H'));
  const descendant = font.lookup(PDFName.of('DescendantFonts'), PDFArray).lookup(0, PDFDict);
  const map = descendant.lookup(PDFName.of('CIDToGIDMap'));
  if (!(map instanceof PDFRawStream)) throw new Error('Missing CIDToGIDMap');
  expect([...decodePDFRawStream(map).decode()]).toEqual([0, 0, 0, 1, 0, 1, 0, 2]);
  const widths = descendant.lookup(PDFName.of('W'), PDFArray).lookup(1, PDFArray);
  expect(widths.size()).toBe(3);
  for (const [i, glyph] of [one, one, two].entries())
    expect(widths.lookup(i, PDFNumber).asNumber()).toBeCloseTo(
      (original.getGlyph(glyph).advanceWidth * 1000) / original.unitsPerEm
    );
  const stream = font.lookup(PDFName.of('ToUnicode'));
  if (!(stream instanceof PDFRawStream)) throw new Error('Missing ToUnicode');
  const unicode = new TextDecoder().decode(decodePDFRawStream(stream).decode());
  expect(unicode).toContain('<0001> <0061>');
  expect(unicode).toContain('<0002> <0062>');
  expect(unicode).toContain('<0003> <0020>');
});

test('a CFF subset gives a shared outline a charstring for each text', async () => {
  const doc = await PDFDocument.create();
  const face = new EmbeddedFace(
    create,
    doc,
    {
      bytes: new Uint8Array(readFileSync(new URL('./fixtures/CJK.subset.otf', import.meta.url))),
      faceIndex: 0,
      request: { family: 'Noto Sans CJK JP', weight: 400, style: 'normal' },
    } as unknown as ExportAdmittedFontFace,
    1
  );
  // A large source face must not trigger the TrueType composite reserve.
  Object.defineProperty(face, 'glyphCount', { value: 65535 });
  expect(face.encode(1, 'a')).toBe('0001');
  expect(face.encode(1, 'b')).toBe('0002');
  expect(face.encode(2, 'c')).toBe('0003');
  await face.finish(new Work(new AbortController().signal));
  const font = doc.context.lookup(face.ref, PDFDict);
  expect(font.get(PDFName.of('Encoding'))).toBe(PDFName.of('Identity-H'));
  const descendant = font.lookup(PDFName.of('DescendantFonts'), PDFArray).lookup(0, PDFDict);
  expect(descendant.get(PDFName.of('Subtype'))).toBe(PDFName.of('CIDFontType0'));
  expect(descendant.has(PDFName.of('CIDToGIDMap'))).toBe(false);
});
