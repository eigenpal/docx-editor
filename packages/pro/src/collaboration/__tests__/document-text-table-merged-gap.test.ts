/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A text-anchored table (`w:tblpPr`, `CT_TblPPr`, ECMA-376 Part 1 §17.4.57) whose merged text
// (`w:vMerge`, `CT_VMerge`, §17.4.84) fits its rows floats for every peer, and the text after
// it fills the gap above it.
import { expect, test } from 'bun:test';
import { createFixedMeasurer } from '../../../../core/src/layout/fixed-measurer.ts';
import { checkPeers } from './document-form-peer-support.ts';

const paragraph = (text: string, twips = 240) =>
  `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="${twips}" w:lineRule="exact"/></w:pPr>` +
  (text ? `<w:r><w:t>${text}</w:t></w:r>` : '') +
  '</w:p>';

test.each([14, 15])(
  'both editors keep text in the gap above a floating table with merged rows in mode %d',
  async (mode) => {
    // Five 14pt lines share four 20pt rows on a 145pt page. In the first row alone they need
    // 130pt with the other rows, and the table starts at 37pt.
    const merged = ['Mone', 'Mtwo', 'Mthree', 'Mfour', 'Mfive']
      .map((text) => paragraph(text, 280))
      .join('');
    const rows = ['Aone', 'Btwo', 'Cthree', 'Dfour'].map(
      (text, index) =>
        '<w:tr><w:trPr><w:trHeight w:val="400" w:hRule="atLeast"/></w:trPr><w:tc><w:tcPr>' +
        '<w:tcW w:w="2400" w:type="dxa"/>' +
        (index === 0
          ? `<w:vMerge w:val="restart"/></w:tcPr>${merged}`
          : `<w:vMerge/></w:tcPr>${paragraph('')}`) +
        `</w:tc><w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/></w:tcPr>${paragraph(text)}</w:tc></w:tr>`
    );
    const source =
      paragraph('Lead') +
      '<w:tbl><w:tblPr><w:tblpPr w:leftFromText="180" w:rightFromText="180" w:vertAnchor="text" w:horzAnchor="margin" w:tblpY="500"/>' +
      '<w:tblW w:w="4800" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>' +
      `${rows.join('')}</w:tbl>${paragraph('Above')}${paragraph('Below', 360)}` +
      '<w:sectPr><w:pgSz w:w="6000" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
    await checkPeers(source, mode, [['Lead', 'Mone', 'Mfive', 'Dfour', 'Above', 'Below']], {
      measurer: createFixedMeasurer(5, 12),
      checkTable(table, page) {
        expect(table.positioned).toBe(true);
        expect(table.box.y).toBeCloseTo(37, 5);
        expect(table.box.height).toBeCloseTo(80, 5);
        const tops = page.fragments.flatMap((block) =>
          block.kind === 'paragraph' ? block.lines.map((line) => line.box.y) : []
        );
        // The lead line, the line in the 25pt gap, and the 18pt line that the gap cannot hold.
        expect(tops).toHaveLength(3);
        expect(tops[1]).toBeCloseTo(12, 5);
        expect(tops[2]).toBeCloseTo(117, 5);
      },
    });
  }
);
