/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `w:noLeading` (CT_OnOff, ECMA-376 Part 4 §14.8.3.29) in an exported page: the text moves up by
// the line gap of the font, and a highlight still covers the line around its baseline.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { createFontSource } from '@docx-editor.dev/core/editor';
import { exportPdf } from '../src/index.ts';
import { formatDefaultsDocx } from './fixture.ts';
import { baselineYPositions } from './glyph-positions.ts';

const FAMILY = 'Gap Sans';
const SIZE = 200;
const PAGE_TOP = 792 - 36;
/** The `hhea` values of the face, as points at {@link SIZE}. */
const [ASCENT, DESCENT, GAP] = [1854, 434, 67].map((units) => (units / 2048) * SIZE) as [
  number,
  number,
  number,
];
const source = createFontSource(
  new Uint8Array(
    readFileSync(new URL('../../fonts/assets/LiberationSans-Regular.ttf', import.meta.url))
  ),
  { family: FAMILY, weight: 400, style: 'normal' }
);
if ('failure' in source) throw new Error(JSON.stringify(source.failure));
const fontSource = source.source;

const RELATIONSHIPS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const BODY =
  '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>' +
  `<w:r><w:rPr><w:rFonts w:ascii="${FAMILY}" w:hAnsi="${FAMILY}"/><w:sz w:val="${SIZE * 2}"/>` +
  '<w:highlight w:val="yellow"/></w:rPr><w:t>Text</w:t></w:r></w:p>' +
  '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
  '<w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720" w:header="720" w:footer="720" w:gutter="0"/>' +
  '</w:sectPr>';

async function exported(option: string) {
  const document = formatDefaultsDocx(BODY, {
    'word/_rels/document.xml.rels':
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      `<Relationship Id="settings" Type="${RELATIONSHIPS}/settings" Target="settings.xml"/></Relationships>`,
    'word/settings.xml':
      '<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      `<w:compat>${option}</w:compat></w:settings>`,
  });
  const result = await exportPdf(document, {
    useSystemFonts: false,
    fonts: { sources: [fontSource], defaultFont: { family: FAMILY, sizeHalfPoints: 22 } },
  });
  const commands = (await PDFDocument.load(result.bytes)).context
    .enumerateIndirectObjects()
    .flatMap(([, object]) =>
      object instanceof PDFRawStream
        ? [new TextDecoder().decode(decodePDFRawStream(object).decode())]
        : []
    )
    .join('\n');
  const fill = /1 1 0 rg [\d.-]+ ([\d.-]+) [\d.-]+ ([\d.-]+) re f/.exec(commands);
  if (!fill) throw new Error('The page has no highlight');
  const [baseline] = await baselineYPositions(result.bytes);
  return { baseline: baseline!, bottom: Number(fill[1]), top: Number(fill[1]) + Number(fill[2]) };
}

test('an exported line leaves out the font leading, and its highlight stays on the baseline', async () => {
  const off = await exported('');
  const on = await exported('<w:noLeading/>');
  expect(off.baseline).toBeCloseTo(PAGE_TOP - GAP - ASCENT, 0);
  expect(on.baseline).toBeCloseTo(PAGE_TOP - ASCENT, 0);
  expect(on.baseline - off.baseline).toBeGreaterThan(GAP - 0.5);
  for (const page of [off, on]) {
    expect(Math.abs(page.top - PAGE_TOP)).toBeLessThan(0.5);
    expect(Math.abs(page.baseline - page.bottom - DESCENT)).toBeLessThan(0.5);
  }
});
