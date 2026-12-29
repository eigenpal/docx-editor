/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Adjacent paragraphs whose outer borders match share one box when their `w:between` differs
// (`w:pBdr`, CT_PBdr, ECMA-376 Part 1 §17.3.1.24; CT_Border, §17.3.1.5). The PDF places the next
// line at the same step as the layout, within the rounding of its paint grid.
import { expect, test } from 'bun:test';
import { exportPdf } from '../src/index.ts';
import { docx } from './fixture.ts';
import { baselineYPositions } from './glyph-positions.ts';

const edge = (side: string, space: number, val = 'single') =>
  `<w:${side} w:val="${val}" w:sz="4" w:space="${space}" w:color="auto"/>`;
const line = (between: string) =>
  `<w:p><w:pPr><w:pBdr>${edge('left', 4)}${edge('bottom', 5)}${edge('right', 4)}${between}</w:pBdr>` +
  '<w:spacing w:before="0" w:after="0" w:line="200" w:lineRule="exact"/></w:pPr>' +
  '<w:r><w:t>x</w:t></w:r></w:p>';

const between = (space: number, val?: string) => edge('between', space, val);
const cases: [string, string, string, number][] = [
  ['neither paragraph has a between border', '', '', 0],
  ['both have the same one', between(1), between(1), 2.5],
  ['only the paragraph above has one', between(1), '', 1.5],
  ['only the paragraph below has one', '', between(1), 1],
  ['the spaces differ', between(1), between(2), 3.5],
  ['only the paragraph above has a none border', between(1, 'none'), '', 1],
];

for (const [name, above, below, added] of cases)
  test(name, async () => {
    const { bytes } = await exportPdf(docx(line(above) + line(below)), {
      fidelityPolicy: 'best-effort',
      useSystemFonts: false,
    });
    const [first, second] = await baselineYPositions(bytes);
    // One device unit is 0.24pt.
    expect(Math.abs(first! - second! - 10 - added)).toBeLessThanOrEqual(0.24);
  });
