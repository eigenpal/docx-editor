/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { exportPdf } from '../src/index.ts';
import { docx, paragraph } from './fixture.ts';
import { glyphPositions } from './glyph-positions.ts';

// One `Tm` per run, not per glyph. An absolute text matrix costs about 40 bytes a character;
// a `TJ` adjustment costs about 10 and places the glyph just as exactly, because the viewer
// advances by the width this PDF declares and the number carries only the remainder.
test('a run of text emits one text matrix and one TJ array, not one per glyph', async () => {
  const text = 'Efficiency matters for long documents';
  const result = await exportPdf(docx(paragraph(text)), { useSystemFonts: false });
  const pdf = await getDocument({ data: result.bytes.slice(), useSystemFonts: false }).promise;
  try {
    const list = await (await pdf.getPage(1)).getOperatorList();
    const matrices = list.fnArray.filter((fn: number) => fn === OPS.setTextMatrix).length;
    const shows = list.fnArray.filter((fn: number) => fn === OPS.showText).length;
    // One matrix for the run, and the glyphs travel together in one show.
    expect(matrices).toBeLessThan(text.length / 4);
    expect(shows).toBeLessThan(text.length / 4);
    expect(shows).toBeGreaterThan(0);
  } finally {
    await pdf.loadingTask.destroy();
  }
});

// The saving must not cost accuracy: a viewer that advances by the declared widths and
// applies the adjustments still walks every glyph left to right, one after another.
test('batched glyphs keep their positions', async () => {
  const text = 'Positions must not drift along a line';
  const result = await exportPdf(docx(paragraph(text)), { useSystemFonts: false });
  const xs = await glyphPositions(result.bytes);
  expect(xs).toHaveLength(text.length);
  for (let i = 1; i < xs.length; i += 1) expect(xs[i]!).toBeGreaterThan(xs[i - 1]!);
});

// A `TJ` adjustment is a multiple of the em, so a very small size across a very wide gap can
// exceed the writer's number range. The batch must break there and open a new matrix instead of
// writing a number the file cannot carry. Half-point text across a 20-inch tab does it: about
// 2,800 em, past the 1,000-em ceiling.
test('an adjustment past the writer range breaks the batch instead of failing the export', async () => {
  const body =
    '<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="30000"/></w:tabs></w:pPr>' +
    '<w:r><w:rPr><w:sz w:val="1"/></w:rPr><w:t>A</w:t></w:r>' +
    '<w:r><w:rPr><w:sz w:val="1"/></w:rPr><w:tab/><w:t>B</w:t></w:r></w:p>' +
    '<w:sectPr><w:pgSz w:w="31680" w:h="15840"/>' +
    '<w:pgMar w:top="720" w:right="360" w:bottom="720" w:left="360" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';
  const result = await exportPdf(docx(body), { useSystemFonts: false });
  const xs = await glyphPositions(result.bytes);
  expect(xs).toHaveLength(2);
  // 'B' lands at the tab stop, a long way from 'A': the positions survived the break.
  expect(xs[1]! - xs[0]!).toBeGreaterThan(1000);
  const pdf = await getDocument({ data: result.bytes.slice(), useSystemFonts: false }).promise;
  try {
    const list = await (await pdf.getPage(1)).getOperatorList();
    const matrices = list.fnArray.filter((fn: number) => fn === OPS.setTextMatrix).length;
    expect(matrices).toBeGreaterThanOrEqual(2);
  } finally {
    await pdf.loadingTask.destroy();
  }
});

test('an interior tab narrower than a space separates words without moving the following glyph', async () => {
  const body =
    '<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="130"/></w:tabs></w:pPr>' +
    '<w:r><w:rPr><w:sz w:val="20"/></w:rPr><w:t>1</w:t><w:tab/><w:t>2</w:t></w:r></w:p>';
  const result = await exportPdf(docx(body), { useSystemFonts: false });
  expect(result.diagnostics).toEqual([]);
  const positions = await glyphPositions(result.bytes);
  const ink = await glyphPositions(result.bytes, true);
  expect(ink).toHaveLength(2);
  expect(ink[1]! - ink[0]!).toBeCloseTo(6.5, 2);
  expect(positions).toHaveLength(3);
  expect(positions[1]!).toBeGreaterThan(ink[0]!);
  expect(positions[1]!).toBeLessThan(ink[1]!);
});

test('tabs at line edges introduce no space glyphs', async () => {
  const body = '<w:p><w:r><w:tab/><w:t>A</w:t><w:tab/></w:r></w:p>';
  const result = await exportPdf(docx(body), { useSystemFonts: false });
  expect(await glyphPositions(result.bytes)).toHaveLength(1);
});

function twoCells(mark: string, label: string, width = 260) {
  const cell = (what: string, size: number, span: number) =>
    `<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="${size}"/><w:gridSpan w:val="${span}"/></w:tcPr>` +
    '<w:p><w:r><w:rPr><w:sz w:val="24"/></w:rPr>' +
    `<w:t xml:space="preserve">${what}</w:t></w:r></w:p></w:tc>`;
  return (
    `<w:tbl><w:tblPr><w:tblW w:type="dxa" w:w="${width + 2160}"/><w:tblLayout w:type="fixed"/>` +
    '<w:tblCellMar><w:left w:w="20" w:type="dxa"/><w:right w:w="20" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
    `<w:tblGrid><w:gridCol w:w="${width / 2}"/><w:gridCol w:w="${width / 2}"/><w:gridCol w:w="2160"/></w:tblGrid>` +
    `<w:tr>${cell(mark, width, 2)}${cell(label, 2160, 1)}</w:tr></w:tbl>`
  );
}

test('a standalone box and the next cell label copy separately across a narrow gap', async () => {
  const result = await exportPdf(docx(twoCells('☐', 'A')), { useSystemFonts: false });
  const ink = await glyphPositions(result.bytes, true);
  expect(ink).toHaveLength(2);
  expect(ink[1]! - ink[0]!).toBeCloseTo(13, 0);
  const positions = await glyphPositions(result.bytes);
  expect(positions).toHaveLength(3);
  expect(positions[1]!).toBeGreaterThan(ink[0]!);
  expect(positions[1]!).toBeLessThan(ink[1]!);
});

test.each([
  ['X', 'A', 260],
  ['☐', ' A', 260],
  ['☐', 'A', 800],
  ['☐', '', 260],
] as const)(
  'cell text "%s" and "%s" at width %d need no additional spaces',
  async (mark, label, width) => {
    const result = await exportPdf(docx(twoCells(mark, label, width)), { useSystemFonts: false });
    expect(await glyphPositions(result.bytes)).toHaveLength(mark.length + label.length);
  }
);
