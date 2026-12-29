/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The cells of a floating table (`w:tblpPr`, `CT_TblPPr`, ECMA-376 Part 1 §17.4.57) ignore a
// square (`wp:wrapSquare`, `CT_WrapSquare`, §20.4.2.17) anchored before it, for every peer.
import { expect, test } from 'bun:test';
import { createFixedMeasurer } from '../../../../core/src/layout/fixed-measurer.ts';
import { checkPeers, picture } from './document-form-peer-support.ts';

const paragraph = (text: string, content = '') =>
  '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr>' +
  `${content}<w:r><w:t>${text}</w:t></w:r></w:p>`;

/** A 40pt x 60pt square 60pt from the column and 10pt below its paragraph's top. */
const square = picture(1, true)
  .replace('behindDoc="1"', 'behindDoc="0"')
  .replace('<wp:wrapNone/>', '<wp:wrapSquare wrapText="bothSides"/>')
  .replace('>25400<', '>762000<')
  .replace('>12700<', '>127000<')
  .replaceAll('cx="254000" cy="254000"', 'cx="508000" cy="762000"');

const cell = (text: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${paragraph(text)}</w:tc>`;
const row = (first: string, second: string) =>
  '<w:tr><w:trPr><w:trHeight w:hRule="atLeast" w:val="400"/></w:trPr>' +
  `${cell(first)}${cell(second)}</w:tr>`;

for (const mode of [14, 15])
  test.each([
    ['text', 400, 32],
    ['page', 1241, 32],
  ])(
    `both editors keep the cells of a %s-anchored table whole over a square in mode ${mode}`,
    async (anchor, offset, top) => {
      const table =
        `<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="${anchor}" w:horzAnchor="margin" w:tblpXSpec="center" w:tblpY="${offset}"/>` +
        '<w:tblW w:w="4000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
        '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
        `${row('Cell', 'words in the cell')}${row('words in the cell', 'Last')}</w:tbl>`;
      const source =
        paragraph('Start', square) +
        table +
        paragraph('After') +
        '<w:sectPr><w:pgSz w:w="6000" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
      await checkPeers(source, mode, [['Start', 'Cell', 'Last', 'After']], {
        pictures: 'beside',
        measurer: createFixedMeasurer(5, 12),
        checkTable(placed) {
          expect(placed.box.y).toBeCloseTo(top, 5);
          expect(placed.rows.map((r) => r.box.height)).toEqual([20, 20]);
          for (const { cells } of placed.rows)
            for (const { box, blocks } of cells) {
              const [block] = blocks;
              if (block?.kind !== 'paragraph') throw new Error('Missing cell text');
              expect(block.lines).toHaveLength(1);
              // The text starts at the cell margin, not after the square.
              expect(block.lines[0]!.spans[0]!.box.x - box.x).toBeLessThan(6);
            }
        },
      });
    }
  );
