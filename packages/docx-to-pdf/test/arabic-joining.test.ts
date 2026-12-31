/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createFontSource } from '@docx-editor.dev/core/editor';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { forEachSemanticSpan, linesOf } from '@docx-editor.dev/core/layout';
import { exportPdf } from '../src/index.ts';
import { openExportSession } from '../src/open-session.ts';
import { docx } from './fixture.ts';

// Arabic in a Latin run face: Arial resolves to Liberation Sans, which has no Arabic, so the
// whole run takes a glyph fallback. The packaged math face maps the basic Arabic letters but
// has no joining lookups, and it precedes the Arabic face in the fallback order.
const WORD = 'الحقيقي';

test('right-to-left text preserves the letters of single-glyph lam-alef ligatures on copy', async () => {
  const file = new URL(
    '../../core/src/layout/__tests__/fixtures/fonts/DejaVuSans.ttf',
    import.meta.url
  );
  const face = createFontSource(new Uint8Array(readFileSync(file)), {
    family: 'Example',
    weight: 400,
    style: 'normal',
  });
  if ('failure' in face) throw Error('Cannot read the fixture face');
  const lines = ['سلام لا لأ لإ لآ', 'لا', 'ال'];
  const result = await exportPdf(
    docx(
      lines
        .map(
          (text) =>
            '<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Example" w:cs="Example"/>' +
            `<w:rtl/></w:rPr><w:t>${text}</w:t></w:r></w:p>`
        )
        .join('')
    ),
    {
      fonts: { sources: [face.source], defaultFont: { family: 'Example', sizeHalfPoints: 24 } },
      useSystemFonts: false,
    }
  );
  const pdf = await getDocument({ data: result.bytes.slice(), useSystemFonts: false }).promise;
  try {
    const content = await (await pdf.getPage(1)).getTextContent();
    expect(content.items.map((item) => ('str' in item ? item.str : '')).join('')).toBe(
      lines.join('')
    );
  } finally {
    await pdf.loadingTask.destroy();
  }
});

const input = docx(
  `<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:rtl/></w:rPr><w:t>${WORD}</w:t></w:r></w:p>`
);

test('a fallback Arabic run is shaped with joining forms in a face that declares Arabic', async () => {
  // No system fonts: an installed Arial with Arabic glyphs would hide the fallback.
  const opened = await openExportSession(input, { useSystemFonts: false });
  if (!opened.ok) throw new Error(opened.reason);
  try {
    const layout = await opened.session.layout();
    const spans: Parameters<Parameters<typeof forEachSemanticSpan>[1]>[0]['span'][] = [];
    forEachSemanticSpan(layout, (visit) => spans.push(visit.span));
    const span = spans.find((candidate) => candidate.text === WORD);
    if (!span) throw new Error('The Arabic span was not laid out');
    const shaped = opened.session.shapeLaidOutText(span);
    if (!shaped) throw new Error('The Arabic span was not shaped');
    expect(shaped.font.family).toBe('Noto Sans Arabic');
    const glyphsAt = (offset: number) =>
      shaped.run.glyphs.filter((glyph) => glyph.cluster === offset).map((glyph) => glyph.id);
    // U+064A YEH is medial at offset 4 and final at offset 6; U+0642 QAF is medial at both
    // 3 and 5. An unjoined run draws the same isolated glyph for every YEH.
    expect(glyphsAt(4)).not.toEqual(glyphsAt(6));
    expect(glyphsAt(3)).toEqual(glyphsAt(5));
  } finally {
    opened.session.dispose();
  }
});

test('joined Arabic extracts as logical words without control characters', async () => {
  // "Test": TEH and BEH draw their dots as separate glyphs in the packaged Arabic face.
  const word = 'اختبار';
  const result = await exportPdf(
    docx(
      `<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:rtl/></w:rPr><w:t>${word} ${WORD}</w:t></w:r></w:p>`
    ),
    { useSystemFonts: false }
  );
  const pdf = await getDocument({ data: result.bytes.slice(), useSystemFonts: false }).promise;
  try {
    const content = await (await pdf.getPage(1)).getTextContent();
    const text = content.items.map((item) => ('str' in item ? item.str : '')).join('');
    expect(text).toBe(`${word} ${WORD}`);
  } finally {
    await pdf.loadingTask.destroy();
  }
});

test('a word split into two colored runs joins across the split, in layout and paint', async () => {
  // "المستفيد" (the beneficiary), with its last two letters in red. FEH and YEH meet at the
  // run boundary and must keep their medial forms, as in the one-run control paragraph.
  const run = (text: string, color = '') =>
    `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>${color}<w:rtl/></w:rPr><w:t>${text}</w:t></w:r>`;
  const opened = await openExportSession(
    docx(
      `<w:p><w:pPr><w:bidi/></w:pPr>${run('المستف')}${run('يد', '<w:color w:val="C00000"/>')}</w:p>` +
        `<w:p><w:pPr><w:bidi/></w:pPr>${run('المستفيد')}</w:p>`
    ),
    { useSystemFonts: false }
  );
  if (!opened.ok) throw new Error(opened.reason);
  try {
    const layout = await opened.session.layout();
    const visits: Parameters<Parameters<typeof forEachSemanticSpan>[1]>[0][] = [];
    forEachSemanticSpan(layout, (visit) => visits.push(visit));
    const glyphs = (text: string) => {
      const visit = visits.find((candidate) => candidate.span.text === text);
      if (!visit) throw new Error(`No span for ${text}`);
      const shaped = opened.session.shapeLaidOutText(visit.span);
      if (!shaped) throw new Error(`No shaping for ${text}`);
      // Logical order, whatever the run direction put first.
      return {
        ids: [...shaped.run.glyphs].sort((a, b) => a.cluster - b.cluster).map((g) => g.id),
        width: visit.span.box.width,
      };
    };
    const first = glyphs('المستف');
    const second = glyphs('يد');
    const whole = glyphs('المستفيد');
    expect([...first.ids, ...second.ids]).toEqual(whole.ids);
    // Layout measured the joined forms, so the split word is as wide as the whole one.
    expect(first.width + second.width).toBeCloseTo(whole.width, 3);
  } finally {
    opened.session.dispose();
  }
});

test('only the edge word of a run reads the neighbouring run', async () => {
  // "كتاب بيت كلب" with the first two letters in red. Tracked changes split words like this.
  // The later words follow a space, so they must shape and measure as in one run.
  const run = (text: string, color = '') =>
    `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>${color}<w:rtl/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const opened = await openExportSession(
    docx(
      `<w:p><w:pPr><w:bidi/></w:pPr>${run('كت', '<w:color w:val="C00000"/>')}${run('اب بيت كلب')}</w:p>` +
        `<w:p><w:pPr><w:bidi/></w:pPr>${run('كتاب بيت كلب')}</w:p>`
    ),
    { useSystemFonts: false }
  );
  if (!opened.ok) throw new Error(opened.reason);
  try {
    const layout = await opened.session.layout();
    const byParagraph = new Map<
      object,
      Parameters<Parameters<typeof forEachSemanticSpan>[1]>[0][]
    >();
    forEachSemanticSpan(layout, (visit) => {
      const list = byParagraph.get(visit.paragraph) ?? [];
      list.push(visit);
      byParagraph.set(visit.paragraph, list);
    });
    const [split, whole] = [...byParagraph.values()].map((visits) => {
      const logical = [...visits].sort((a, b) => a.span.range.start - b.span.range.start);
      const ids: number[] = [];
      let width = 0;
      const widthOf = new Map<string, number>();
      for (const visit of logical) {
        const shaped = opened.session.shapeLaidOutText(visit.span);
        if (!shaped) throw new Error(`No shaping for ${visit.span.text}`);
        for (const glyph of [...shaped.run.glyphs].sort((a, b) => a.cluster - b.cluster))
          ids.push(glyph.id);
        width += visit.span.box.width;
        widthOf.set(visit.span.text, visit.span.box.width);
      }
      return { ids, width, widthOf, text: logical.map((visit) => visit.span.text).join('') };
    });
    expect(split!.text).toBe(whole!.text);
    // Same contextual forms everywhere, the joined edge word included.
    expect(split!.ids).toEqual(whole!.ids);
    // The words after the edge word measure exactly as in one run.
    for (const word of ['بيت ', 'كلب'])
      expect(split!.widthOf.get(word)).toBeCloseTo(whole!.widthOf.get(word)!, 6);
    // Context changes forms, not positioning: a kern or cursive offset between the two
    // separately shaped halves of the edge word is not applied, so allow that much.
    expect(Math.abs(split!.width - whole!.width)).toBeLessThan(0.25);
  } finally {
    opened.session.dispose();
  }
});

test('Latin text in a missing Arabic family keeps a text face and its line height', async () => {
  // For w:rFonts (CT_Fonts, ECMA-376 Part 1, 17.3.2.26), substitution (17.8.2) must not name
  // the packaged Arabic face for the whole family: that face has Latin letters too, no bold or
  // italic, and a line almost twice as tall. Arabic letters reach it through glyph fallback.
  const paragraph = (family: string, text: string, properties: string) =>
    `<w:p><w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}" w:cs="${family}"/>${properties}</w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  const opened = await openExportSession(
    docx(
      ['Traditional Arabic', 'Arial']
        .map(
          (family) =>
            paragraph(family, 'Contract 2026', '<w:b/>') + paragraph(family, WORD, '<w:rtl/>')
        )
        .join('')
    ),
    { useSystemFonts: false }
  );
  if (!opened.ok) throw new Error(opened.reason);
  try {
    const layout = await opened.session.layout();
    const faces = new Map<string, Set<string>>();
    forEachSemanticSpan(layout, ({ span }) => {
      const { request } = opened.session.shapeLaidOutText(span)!.run.fontSpans[0]!.font;
      const drawn = faces.get(span.text === WORD ? 'arabic' : 'latin') ?? new Set();
      faces.set(span.text === WORD ? 'arabic' : 'latin', drawn);
      drawn.add(`${request.family} ${request.weight}`);
    });
    expect([...faces.get('latin')!]).toEqual(['Liberation Sans 700']);
    expect([...faces.get('arabic')!]).toEqual(['Noto Sans Arabic 400']);
    const heights = linesOf(layout).map((line) => line.box.height);
    expect(heights.slice(0, 2)).toEqual(heights.slice(2));
  } finally {
    opened.session.dispose();
  }
});
