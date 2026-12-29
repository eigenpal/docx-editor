/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createFontSource } from '@docx-editor.dev/core/editor';
import { exportPdf } from '../src/index.ts';
import { docx, paragraph } from './fixture.ts';
import { glyphPositions } from './glyph-positions.ts';

const FAMILY = 'DejaVu Sans';
const bytes = new Uint8Array(
  readFileSync(
    new URL('../../core/src/layout/__tests__/fixtures/fonts/DejaVuSans.ttf', import.meta.url)
  )
);
const source = createFontSource(bytes, { family: FAMILY, weight: 400, style: 'normal' });
if ('failure' in source) throw new Error(JSON.stringify(source.failure));
const fonts = { sources: [source.source], defaultFont: { family: FAMILY, sizeHalfPoints: 22 } };

// `w:docGrid/@w:charSpace` (CT_DocGrid, ECMA-376 Part 1 §17.6.5) and the run opt-out
// `w:rPr/w:snapToGrid` (CT_OnOff, §17.3.2.34).
test.each([
  [4096, '', 1],
  [-849, '', -849 / 4096],
  [4096, '<w:snapToGrid w:val="0"/>', 0],
])('a character grid of %p with %p moves each glyph by %p pt', async (space, rPr, pitch) => {
  const { bytes: pdf } = await exportPdf(
    docx(
      paragraph('oooooooo', `<w:rPr>${rPr}<w:sz w:val="22"/></w:rPr>`) +
        `<w:sectPr><w:docGrid w:type="linesAndChars" w:linePitch="312" w:charSpace="${space}"/></w:sectPr>`
    ),
    { useSystemFonts: false, fonts }
  );
  const xs = await glyphPositions(pdf);
  expect(xs).toHaveLength(8);
  expect(xs[7]! - xs[0]!).toBeCloseTo(7 * ((1253 * 11) / 2048 + pitch), 4);
});

// `w:balanceSingleByteDoubleByteWidth` (CT_OnOff, ECMA-376 Part 1 §17.15.3.3) halves the pitch of
// Latin text. `w:useFELayout` does not change it.
const BALANCED = '<w:balanceSingleByteDoubleByteWidth/>';
const FE_LAYOUT = '<w:useFELayout/>';
test.each([
  ['', 1],
  [BALANCED, 0.5],
  [FE_LAYOUT, 1],
  [BALANCED + FE_LAYOUT, 0.5],
  [`<w:balanceSingleByteDoubleByteWidth w:val="0"/>${FE_LAYOUT}`, 1],
])('with %p, a one-point character grid moves each Latin glyph by %p pt', async (compat, pitch) => {
  const { bytes: pdf } = await exportPdf(
    docx(
      paragraph('oooooooo', '<w:rPr><w:sz w:val="22"/></w:rPr>') +
        '<w:sectPr><w:docGrid w:type="linesAndChars" w:linePitch="312" w:charSpace="4096"/></w:sectPr>',
      {
        'word/settings.xml': `<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:compat>${compat}</w:compat></w:settings>`,
        'word/_rels/document.xml.rels':
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rSettings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/></Relationships>',
      }
    ),
    { useSystemFonts: false, fonts }
  );
  const xs = await glyphPositions(pdf);
  expect(xs).toHaveLength(8);
  expect(xs[7]! - xs[0]!).toBeCloseTo(7 * ((1253 * 11) / 2048 + pitch), 4);
});
