/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A `none` paragraph border (`w:pBdr`, CT_PBdr, ECMA-376 Part 1 §17.3.1.24; ST_Border, §17.18.2)
// keeps its `w:space` in the PDF and paints no mark. A `nil` border keeps nothing.
import { expect, test } from 'bun:test';
import { PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { exportPdf } from '../src/index.ts';
import { docx } from './fixture.ts';
import { baselineYPositions } from './glyph-positions.ts';

const options = { fidelityPolicy: 'best-effort', useSystemFonts: false } as const;

/** The page operators only; font programs and maps are also streams. */
async function pageOperators(bytes: Uint8Array): Promise<string> {
  const parsed = await PDFDocument.load(bytes);
  return parsed.context
    .enumerateIndirectObjects()
    .flatMap(([, object]) =>
      object instanceof PDFRawStream
        ? [new TextDecoder().decode(decodePDFRawStream(object).decode())]
        : []
    )
    .filter((stream) => /\bBT\b[\s\S]*\bT[jJ]\b/.test(stream))
    .join('\n');
}

const edges = (val: string, sides: readonly string[]) =>
  `<w:pBdr>${sides
    .map((side) => `<w:${side} w:val="${val}" w:sz="8" w:space="1" w:color="FF0000"/>`)
    .join('')}</w:pBdr>`;
const line = (props = '') =>
  `<w:p><w:pPr>${props}<w:spacing w:before="0" w:after="0" w:line="260" w:lineRule="exact"/></w:pPr>` +
  '<w:r><w:t>x</w:t></w:r></w:p>';
const sample = (val: string) => {
  const outer = edges(val, ['top', 'bottom']);
  const box = edges(val, ['top', 'left', 'bottom', 'right', 'between']);
  return docx(line() + line(outer) + line() + line(box) + line(box) + line());
};

/** Baselines below the first one, in 0.24pt device units. */
async function baselineUnits(bytes: Uint8Array): Promise<number[]> {
  const baselines = await baselineYPositions(bytes);
  return baselines.map((y) => Math.round((baselines[0]! - y) / 0.24));
}

test('none borders move the baselines by their space', async () => {
  const { bytes } = await exportPdf(sample('none'), options);
  expect(await baselineUnits(bytes)).toEqual([0, 59, 117, 176, 238, 296]);
});

test('nil borders leave the baselines on the plain line pitch', async () => {
  const { bytes } = await exportPdf(sample('nil'), options);
  expect(await baselineUnits(bytes)).toEqual([0, 54, 108, 163, 217, 271]);
});

test('undrawn borders paint no stroke and no fill', async () => {
  const operators = async (val: string) =>
    pageOperators((await exportPdf(sample(val), options)).bytes);
  const painted = /1 0 0 (?:rg|RG)/;
  expect(await operators('single')).toMatch(painted);
  for (const val of ['none', 'nil']) {
    const stream = await operators(val);
    expect(stream).not.toMatch(painted);
    expect(stream).not.toMatch(/(?:^|\s)(?:S|s|f\*?|B\*?|b\*?)(?=\s|$)/);
  }
});
