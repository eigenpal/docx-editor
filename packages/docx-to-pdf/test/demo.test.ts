/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { exportPdf } from '../src/index.ts';
import { fixtureEmojiFonts } from './emoji-fixture.ts';
import { docx, paragraph } from './fixture.ts';

const source = new Uint8Array(
  readFileSync(new URL('../../../examples/vite/public/sample.docx', import.meta.url))
);
test('the editor demo exports with local emoji fonts and multilingual drawings', async () => {
  const original = source.slice();
  const result = await exportPdf(source, {
    useSystemFonts: false,
    fallbackFonts: fixtureEmojiFonts,
    fidelityPolicy: 'best-effort',
  });
  expect(source).toEqual(original);
  // The demo uses packaged text fonts and local emoji. Its CJK and equation text draws in the script
  // fallback faces, which the editor's font notice also names; a strict export accepts them.
  expect(result.diagnostics.map((entry) => [entry.severity, entry.message])).toEqual(
    [
      ['SimSun', 'Noto Sans CJK JP'],
      ['MS Gothic', 'Noto Sans CJK JP'],
      ['Malgun Gothic', 'Noto Sans CJK JP'],
      ['Cambria Math', 'Noto Sans Math'],
    ].map(([family, face]) => [
      'information',
      `${family} is drawn in ${face}, a face with other widths; line and page breaks can differ`,
    ])
  );
  expect(result.pageCount).toBe(30);
  const pdf = await getDocument({ data: result.bytes.slice(), useSystemFonts: false }).promise;
  try {
    const pages: string[] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const content = await (await pdf.getPage(i)).getTextContent();
      pages.push(content.items.map((item) => ('str' in item ? item.str : '')).join(''));
    }
    const text = pages.join(' ').normalize('NFC');
    for (const required of [
      'Calibri',
      'SMALL CAPS',
      '☐',
      '☑',
      '☒',
      '日本語のテスト文書',
      '这是一个测试文档',
      '테스트',
      'مستند',
      'Quadratic formula',
      'Standard footnote',
      'END OF COMPREHENSIVE',
      'DrawingML diagrams and charts',
      'Nested workflow',
      'Delivery and capacity',
      'Right to left text',
      'Chinese Japanese and Korean text',
    ])
      expect(text).toContain(required);
    const equations = await (await pdf.getPage(18)).getTextContent();
    const math = equations.items.map((item) => ('str' in item ? item.str : '')).join('');
    expect(math).toContain('√');
    expect(math).toContain('∑');
    expect(math).not.toContain('\uFFFC');
    expect(
      (await (await pdf.getPage(11)).getAnnotations()).filter((a) => a.subtype === 'Highlight')
        .length
    ).toBeGreaterThan(0);
  } finally {
    await pdf.loadingTask.destroy();
  }
});

test('synthetic small caps retain source Unicode and fit their layout width', async () => {
  const result = await exportPdf(
    docx(
      paragraph('Small Straße CAPS', '<w:rPr><w:rFonts w:ascii="Arial"/><w:smallCaps/></w:rPr>')
    ),
    { useSystemFonts: false }
  );
  expect(result.diagnostics).toEqual([]);
  const pdf = await getDocument({ data: result.bytes.slice(), useSystemFonts: false }).promise;
  try {
    const content = await (await pdf.getPage(1)).getTextContent();
    const text = content.items.map((item) => ('str' in item ? item.str : '')).join('');
    expect(text.replace(/ /g, '')).toBe('SmallStraßeCAPS');
    const sizes = content.items.flatMap((item) => ('transform' in item ? [item.transform[3]] : []));
    expect(Math.min(...sizes)).toBeLessThan(Math.max(...sizes));
  } finally {
    await pdf.loadingTask.destroy();
  }
});

test('small capitals and punctuation each round once to the output grid', async () => {
  const result = await exportPdf(
    docx(paragraph('ABC abc.', '<w:rPr><w:smallCaps/><w:sz w:val="18"/></w:rPr>')),
    { useSystemFonts: false }
  );
  expect(result.diagnostics).toEqual([]);
  const pdf = await getDocument({ data: result.bytes.slice(), useSystemFonts: false }).promise;
  try {
    const { items } = await (await pdf.getPage(1)).getTextContent();
    const runs = items.flatMap((item) =>
      'str' in item && item.str.trim() ? [[item.str.trim(), item.transform[3]]] : []
    );
    expect(runs).toEqual([
      ['ABC', 9.12],
      ['abc', 6.96],
      ['.', 9.12],
    ]);
  } finally {
    await pdf.loadingTask.destroy();
  }
});

test('copying a dotted tab separates its label, leader, and page number', async () => {
  const body =
    '<w:p><w:pPr><w:tabs><w:tab w:val="right" w:pos="2942" w:leader="dot"/></w:tabs></w:pPr>' +
    '<w:r><w:t>Section</w:t><w:tab/><w:t>12</w:t></w:r></w:p>';
  const result = await exportPdf(docx(body), { useSystemFonts: false });
  expect(result.diagnostics).toEqual([]);
  const pdf = await getDocument({ data: result.bytes.slice(), useSystemFonts: false }).promise;
  try {
    const { items } = await (await pdf.getPage(1)).getTextContent();
    const text = items.map((item) => ('str' in item ? item.str : '')).join('');
    expect(text).toMatch(/^Section \.{3,} 12$/);
  } finally {
    await pdf.loadingTask.destroy();
  }
});
