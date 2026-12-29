/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { createFixedMeasurer } from '../../../../core/src/layout/fixed-measurer.ts';
import { W } from './document-peer-support.ts';
import { checkPeers, picture } from './document-form-peer-support.ts';

const paragraph = (text: string, height = 240) =>
  `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="${height}" w:lineRule="exact"/></w:pPr>` +
  `<w:r><w:t>${text}</w:t></w:r></w:p>`;

test('both editors move a picture with the cell line that cannot fit on the page', async () => {
  const square = picture(1, true)
    .replace('behindDoc="1"', 'behindDoc="0"')
    .replace('<wp:wrapNone/>', '<wp:wrapSquare wrapText="bothSides"/>')
    .replace('relativeFrom="paragraph"', 'relativeFrom="margin"')
    .replace('>12700<', '>101600<');
  const source =
    paragraph('Lead', 2400) +
    '<w:tbl><w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid><w:tr><w:tc>' +
    paragraph('Above') +
    paragraph('Anchor').replace('</w:p>', square + '</w:p>') +
    '</w:tc></w:tr></w:tbl>' +
    paragraph('After') +
    '<w:sectPr><w:pgSz w:w="6000" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
  await checkPeers(
    source,
    15,
    [
      ['Lead', 'Above'],
      ['Anchor', 'After'],
    ],
    { pictures: 'cellPage' }
  );
});

test.each(['page', 'text'])(
  'both editors keep the picture above the mark of a %s-anchored table',
  async (anchor) => {
    const mark = `<w:p><w:pPr><w:spacing w:before="60"/></w:pPr>${picture(1, true)}</w:p>`;
    const y = anchor === 'page' ? 1040 : 80;
    const floating =
      `<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="${anchor}" w:tblpY="${y}"/><w:tblW w:w="4800" w:type="dxa"/></w:tblPr>` +
      '<w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:hRule="exact" w:val="800"/></w:trPr>' +
      `<w:tc>${paragraph('Cell', 280)}</w:tc></w:tr></w:tbl>`;
    const form =
      paragraph('Label', 280) +
      (anchor === 'page' ? mark + floating : floating + mark) +
      paragraph('After', 280) +
      '<w:sectPr><w:pgSz w:w="6000" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
    await checkPeers(form, 15, [['Label', 'Cell', 'After']], {
      pictures: 'above',
      checkTable(table) {
        expect(table.positioned).toBe(true);
      },
    });
  }
);

test('both editors move only the later table when it covers the first anchor', async () => {
  const table = (label: string, top: number, height: number) =>
    '<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="page" w:horzAnchor="margin" ' +
    `w:tblpY="${(40 + top) * 20 + 1}"/><w:tblW w:type="dxa" w:w="9360"/></w:tblPr>` +
    '<w:tblGrid><w:gridCol w:w="9360"/></w:tblGrid><w:tr><w:trPr>' +
    `<w:trHeight w:hRule="exact" w:val="${height * 20}"/></w:trPr>` +
    `<w:tc>${paragraph(label)}</w:tc></w:tr></w:tbl>`;
  const source =
    paragraph('Start', 520) +
    paragraph('Middle', 360) +
    paragraph('Finish', 400) +
    table('First', 82, 174) +
    paragraph('') +
    paragraph('') +
    table('Second', 43, 60) +
    paragraph('') +
    paragraph('Next') +
    '<w:sectPr><w:pgSz w:w="10960" w:h="7200"/>' +
    '<w:pgMar w:left="800" w:right="800" w:top="800" w:bottom="800"/></w:sectPr>';
  await checkPeers(
    source,
    15,
    [
      ['Start', 'Middle', 'Finish', 'First'],
      ['Second', 'Next'],
    ],
    {
      measurer: createFixedMeasurer(6, 12),
      checkTable(first) {
        expect(first.box.y).toBeCloseTo(82, 5);
      },
    }
  );
});

test('both editors keep a double-spaced line above a table that starts in its extra space', async () => {
  const table =
    '<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="page" w:horzAnchor="margin" w:tblpY="961"/>' +
    '<w:tblW w:w="4800" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid>' +
    '<w:tr><w:trPr><w:trHeight w:hRule="exact" w:val="800"/></w:trPr>' +
    `<w:tc>${paragraph('Cell')}</w:tc></w:tr></w:tbl>`;
  const source =
    table +
    paragraph('Above', 480).replace('w:lineRule="exact"', 'w:lineRule="auto"') +
    paragraph('Below') +
    '<w:sectPr><w:pgSz w:w="6000" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
  await checkPeers(source, 15, [['Above', 'Cell', 'Below']], {
    measurer: createFixedMeasurer(6, 12),
    checkTable(placed, page) {
      const [above, below] = page.fragments.filter((f) => f.kind === 'paragraph');
      expect(placed.box.y).toBeCloseTo(18, 5);
      expect(above!.lines[0]!.box.y).toBeCloseTo(0, 5);
      expect(below!.lines[0]!.box.y).toBeCloseTo(58, 5);
    },
  });
});

test('both editors keep the cell margin inside a shared frame in mode 14', async () => {
  const position = '<w:framePr w:hAnchor="page" w:vAnchor="page" w:x="900" w:y="1200"/>';
  const cell = paragraph('Content').replace('<w:pPr>', '<w:pPr>' + position);
  const source =
    '<w:tbl><w:tblPr><w:tblW w:w="2400" w:type="dxa"/>' +
    '<w:tblCellMar><w:left w:type="dxa" w:w="108"/></w:tblCellMar></w:tblPr>' +
    `<w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc>${cell}</w:tc></w:tr></w:tbl>` +
    paragraph('After') +
    '<w:sectPr><w:pgSz w:w="6000" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
  await checkPeers(source, 14, [['Content', 'After']], {
    checkTable(table) {
      expect(table.box.x).toBeCloseTo(15, 5);
      expect(table.rows[0]!.cells[0]!.blocks[0]!.box.x).toBeCloseTo(20.4, 5);
    },
  });
});

test('both editors place successive full-width floating tables on separate pages when needed', async () => {
  const table = (label: string) =>
    '<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="text" w:horzAnchor="text" w:tblpX="1" w:tblpY="101"/>' +
    '<w:tblLayout w:type="fixed"/><w:tblW w:w="4000" w:type="dxa"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' +
    '<w:tr><w:trPr><w:trHeight w:hRule="exact" w:val="1600"/></w:trPr>' +
    `<w:tc>${paragraph(label)}</w:tc></w:tr></w:tbl>`;
  const body =
    paragraph('Lead', 1100) +
    table('First') +
    paragraph('Middle') +
    table('Second') +
    paragraph('Anchor') +
    '<w:sectPr><w:pgSz w:w="5200" w:h="5200"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
  await checkPeers(
    body,
    14,
    [
      ['First', 'Middle'],
      ['Second', 'Anchor'],
    ],
    {
      keepWholeTables: true,
      checkTable(first, page) {
        expect(page.fragments.filter((f) => f.kind === 'table')).toHaveLength(1);
        expect(first.box.y).toBeCloseTo(55 + 101 / 20, 5);
      },
    }
  );
});

test('both editors keep two-twip offsets across successive text anchors', async () => {
  const row = (text: string) =>
    '<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="text" w:horzAnchor="margin" w:tblpY="2"/>' +
    '<w:tblW w:type="dxa" w:w="4800"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid>' +
    '<w:tr><w:trPr><w:trHeight w:hRule="exact" w:val="400"/></w:trPr>' +
    `<w:tc>${paragraph(text)}</w:tc></w:tr></w:tbl>`;
  const source =
    row('First') +
    paragraph('Middle', 400) +
    row('Second') +
    paragraph('After') +
    '<w:sectPr><w:pgSz w:w="6000" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
  await checkPeers(source, 15, [['First', 'Middle', 'Second', 'After']], {
    checkTable(first, page) {
      const tables = page.fragments.filter((block) => block.kind === 'table');
      expect(tables).toHaveLength(2);
      expect(first.box.y).toBeCloseTo(0.1, 5);
      expect(tables[1]!.box.y).toBeCloseTo(20 + 20 + 0.2, 5);
    },
  });
});

test('both editors move a kept pair below an earlier floating table to the next page', async () => {
  const source =
    paragraph('Lead', 800) +
    '<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="text" w:horzAnchor="margin" w:tblpY="400"/>' +
    '<w:tblW w:type="dxa" w:w="4800"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid>' +
    '<w:tr><w:trPr><w:trHeight w:hRule="exact" w:val="1200"/></w:trPr>' +
    `<w:tc>${paragraph('Cell')}</w:tc></w:tr></w:tbl>` +
    paragraph('Anchor', 320) +
    paragraph('Heading', 400).replace('<w:pPr>', '<w:pPr><w:keepNext/>') +
    paragraph('After', 400) +
    '<w:sectPr><w:pgSz w:w="6000" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
  await checkPeers(
    source,
    15,
    [
      ['Lead', 'Cell', 'Anchor'],
      ['Heading', 'After'],
    ],
    {
      checkTable(table) {
        expect(table.box.y + table.box.height).toBeCloseTo(120, 5);
      },
    }
  );
});

test('both editors use the outside cell margins for a legacy floating percentage table', async () => {
  const source =
    '<w:tbl><w:tblPr><w:tblpPr w:horzAnchor="margin" w:tblpX="201" w:vertAnchor="text" w:tblpY="1"/>' +
    '<w:tblW w:type="pct" w:w="4500"/><w:tblLayout w:type="fixed"/>' +
    '<w:tblBorders><w:left w:val="single" w:sz="8"/><w:right w:val="single" w:sz="8"/></w:tblBorders>' +
    '<w:tblCellMar><w:left w:type="dxa" w:w="108"/><w:right w:type="dxa" w:w="108"/></w:tblCellMar></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="3794"/></w:tblGrid>' +
    `<w:tr><w:tc>${paragraph('Cell')}</w:tc></w:tr></w:tbl>` +
    paragraph('After') +
    '<w:sectPr><w:pgSz w:w="5200" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
  await checkPeers(source, 14, [['Cell', 'After']], {
    checkTable(table) {
      expect(table.box.x).toBeCloseTo(10 - 5.4, 5);
      expect(table.box.width).toBeCloseTo((200 + 10.8) * 0.9, 5);
    },
  });
});

test.each([
  [0, [0.25, 0.5, 0.75]],
  [108, [5.4, 5.4, 5.4]],
] as const)(
  'both editors center the side borders of a legacy floating table on its grid with %d margins',
  async (margin, insets) => {
    // w:tblBorders (CT_TblBorders, ECMA-376 Part 1 §17.4.38) of 0.5, 1, and 1.5pt. Each cell
    // side takes the larger of half its rule and its margin (w:tblCellMar, CT_TblCellMar, §17.4.42).
    const rules = [
      ['left', 4],
      ['right', 12],
      ['insideV', 8],
    ].map(([side, size]) => `<w:${side} w:val="single" w:sz="${size}"/>`);
    const cells = ['First', 'Second', 'Third'].map((text) => `<w:tc>${paragraph(text)}</w:tc>`);
    const source =
      '<w:tbl><w:tblPr><w:tblpPr w:horzAnchor="margin" w:tblpX="201" w:vertAnchor="text" w:tblpY="1"/>' +
      `<w:tblW w:type="dxa" w:w="3600"/><w:tblBorders>${rules.join('')}</w:tblBorders>` +
      '<w:tblLayout w:type="fixed"/><w:tblCellMar>' +
      `<w:left w:type="dxa" w:w="${margin}"/><w:right w:type="dxa" w:w="${margin}"/></w:tblCellMar></w:tblPr>` +
      `<w:tblGrid>${'<w:gridCol w:w="1200"/>'.repeat(3)}</w:tblGrid><w:tr>${cells.join('')}</w:tr></w:tbl>` +
      paragraph('After') +
      '<w:sectPr><w:pgSz w:w="6000" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
    await checkPeers(source, 14, [['First', 'Second', 'Third', 'After']], {
      measurer: createFixedMeasurer(5, 12),
      checkTable(table) {
        // The first text keeps the 10pt position. The grid starts one inset before it.
        const grid = 10 - insets[0];
        const sides = [insets[0], insets[1], insets[1], insets[2]];
        expect(table.box.x).toBeCloseTo(grid, 5);
        table.rows[0]!.cells.forEach((cell, index) => {
          const content = cell.blocks[0]!.box;
          const [left, right] = [sides[index]!, sides[index + 1]!];
          expect(cell.box.x).toBeCloseTo(grid + index * 60, 5);
          expect(content.x).toBeCloseTo(grid + index * 60 + left, 5);
          expect(content.width).toBeCloseTo(60 - left - right, 5);
        });
      },
    });
  }
);

test('both editors align the trailing edge of a floating frame without resizing the cell', async () => {
  const source =
    '<w:tbl><w:tblPr><w:tblpPr w:horzAnchor="margin" w:tblpXSpec="right" w:vertAnchor="text" w:tblpY="1"/>' +
    '<w:tblW w:type="auto" w:w="0"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="3240"/></w:tblGrid>' +
    `<w:tr><w:tc>${paragraph('Cell')}</w:tc></w:tr></w:tbl>` +
    paragraph('After') +
    '<w:sectPr><w:pgSz w:w="6000" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
  await checkPeers(source, 15, [['Cell', 'After']], {
    checkTable(table) {
      expect(table.box.x).toBeCloseTo(240 - 162 - 0.75, 5);
      expect(table.rows[0]!.cells[0]!.box.width).toBeCloseTo(162, 5);
    },
  });
});

test.each([
  ['center', -80],
  ['right', -160],
] as const)(
  'both editors keep a %s-aligned floating table that starts before the page',
  async (spec, x) => {
    // A 400pt table on a 300pt page with a 240pt text column. The page starts at -30.
    const source =
      `<w:tbl><w:tblPr><w:tblpPr w:horzAnchor="margin" w:tblpXSpec="${spec}" w:vertAnchor="text" w:tblpY="1"/>` +
      '<w:tblW w:type="dxa" w:w="8000"/><w:jc w:val="center"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="8000"/></w:tblGrid>' +
      `<w:tr><w:tc>${paragraph('Cell')}</w:tc></w:tr></w:tbl>` +
      paragraph('After') +
      '<w:sectPr><w:pgSz w:w="6000" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
    await checkPeers(source, 15, [['Cell', 'After']], {
      checkTable(table) {
        expect(table.box.x).toBeCloseTo(x, 5);
        expect(table.box.width).toBeCloseTo(400, 5);
      },
    });
  }
);

test('both editors align an automatic grid with the outside of its right border', async () => {
  const source =
    '<w:tbl><w:tblPr><w:tblpPr w:horzAnchor="margin" w:tblpXSpec="right" w:vertAnchor="text"/>' +
    '<w:tblW w:type="auto" w:w="0"/><w:tblLayout w:type="fixed"/>' +
    '<w:tblBorders><w:left w:val="single" w:sz="8"/><w:right w:val="single" w:sz="8"/></w:tblBorders></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="3240"/></w:tblGrid>' +
    `<w:tr><w:tc>${paragraph('Cell')}</w:tc></w:tr></w:tbl>` +
    paragraph('After') +
    '<w:sectPr><w:pgSz w:w="6000" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
  await checkPeers(source, 15, [['Cell', 'After']], {
    checkTable(table) {
      expect(table.box.x).toBeCloseTo(240 - 162 - 0.5, 5);
      expect(table.box.width).toBeCloseTo(162, 5);
    },
  });
});

test('both editors keep the grid of a floating table when a row hides its divider', async () => {
  const cell = (label: string, hidden?: string) => {
    const rule = hidden ? `<w:tcBorders><w:${hidden} w:val="nil"/></w:tcBorders>` : '';
    return `<w:tc><w:tcPr>${rule}</w:tcPr>${paragraph(label)}</w:tc>`;
  };
  const source =
    '<w:tbl><w:tblPr><w:tblpPr w:horzAnchor="margin" w:tblpXSpec="left" w:vertAnchor="text" w:tblpY="1"/>' +
    '<w:tblW w:type="dxa" w:w="3600"/><w:tblBorders><w:left w:val="single" w:sz="4"/>' +
    '<w:right w:val="single" w:sz="4"/><w:insideV w:val="single" w:sz="4"/></w:tblBorders>' +
    '<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="1800"/><w:gridCol w:w="1800"/></w:tblGrid>' +
    `<w:tr>${cell('First', 'right')}${cell('Second', 'left')}</w:tr>` +
    `<w:tr>${cell('Left')}${cell('Right')}</w:tr></w:tbl>` +
    paragraph('After') +
    '<w:sectPr><w:pgSz w:w="6000" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
  await checkPeers(source, 15, [['First', 'Second', 'Left', 'Right', 'After']], {
    checkTable(table) {
      expect(table.box.x).toBeCloseTo(0.25, 5);
      for (const row of table.rows) expect(row.cells[1]!.box.x).toBeCloseTo(90.25, 5);
    },
  });
});

test('both editors place a floating percentage grid inside its borders', async () => {
  const rules = ['left', 'right', 'insideV']
    .map((side) => `<w:${side} w:val="single" w:sz="24"/>`)
    .join('');
  const cell = (label: string) => `<w:tc><w:p><w:r><w:t>${label}</w:t></w:r></w:p></w:tc>`;
  const source =
    '<w:tbl><w:tblPr><w:tblpPr w:horzAnchor="margin" w:tblpXSpec="center" w:vertAnchor="text" w:tblpY="1"/>' +
    `<w:tblW w:type="pct" w:w="5000"/><w:tblBorders>${rules}</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr>` +
    '<w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>' +
    `<w:tr>${cell('Left')}${cell('Right')}</w:tr></w:tbl>` +
    '<w:p><w:r><w:t>After</w:t></w:r></w:p>' +
    '<w:sectPr><w:pgSz w:w="6000" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
  await checkPeers(source, 15, [['Left', 'Right', 'After']], {
    checkTable(table) {
      expect(table.box.x).toBeCloseTo(1.5, 5);
      expect(table.box.width).toBeCloseTo(237, 5);
      expect(table.rows[0]!.cells[1]!.box.x).toBeCloseTo(120, 5);
    },
  });
});

test('both editors reserve the footnote of a numbered floating table during edits', async () => {
  const numbering =
    `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0">` +
    '<w:start w:val="1"/><w:numFmt w:val="ordinal"/><w:lvlText w:val="%1"/>' +
    '<w:pPr><w:ind w:left="300" w:hanging="300"/></w:pPr><w:rPr><w:lang w:val="pl-PL"/></w:rPr></w:lvl>' +
    '</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>';
  const footnotes =
    `<w:footnotes xmlns:w="${W}"><w:footnote w:type="separator" w:id="-1">` +
    paragraph('').replace('<w:t></w:t>', '<w:separator/>') +
    `</w:footnote><w:footnote w:id="1">${paragraph('Note')}</w:footnote></w:footnotes>`;
  const cell = paragraph('Cell')
    .replace('<w:pPr>', '<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>')
    .replace('</w:p>', '<w:r><w:footnoteReference w:id="1"/></w:r></w:p>');
  const source =
    '<w:tbl><w:tblPr><w:tblpPr w:horzAnchor="text" w:vertAnchor="text" w:tblpX="2100" w:tblpY="1"/>' +
    '<w:tblW w:w="1800" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="1800"/></w:tblGrid>' +
    `<w:tr><w:tc>${cell}</w:tc></w:tr></w:tbl>` +
    paragraph('Anchor') +
    paragraph('Spacer', 880) +
    paragraph('Closing', 480).replace('w:lineRule="exact"', 'w:lineRule="auto"') +
    paragraph('Tail') +
    '<w:sectPr><w:pgSz w:w="4000" w:h="2000"/><w:pgMar w:left="0" w:right="0" w:top="0" w:bottom="0"/></w:sectPr>';
  await checkPeers(
    source,
    15,
    [
      ['Cell', 'Anchor'],
      ['Closing', 'Tail'],
    ],
    {
      numbering,
      footnotes,
      footnotePage: 0,
      measurer: createFixedMeasurer(5, 12),
      checkTable(table) {
        expect(table.positioned).toBe(true);
        const content = table.rows[0]!.cells[0]!.blocks[0]!;
        if (content.kind !== 'paragraph') throw Error('Missing cell paragraph');
        expect(content.marker?.text).toBe('1.');
      },
    }
  );
});

test.each([14, 15])(
  'both editors keep the authored place of a table whose merged text fits its rows in mode %d',
  async (mode) => {
    // Four 20pt lines fill the four 20pt rows they span (w:vMerge, CT_VMerge, ECMA-376
    // Part 1 §17.4.84). The first row alone would hold them all and pass the page edge.
    const merged = ['Mone', 'Mtwo', 'Mthree', 'Mfour'].map((text) => paragraph(text, 400)).join('');
    const rows = ['Aone', 'Btwo', 'Cthree', 'Dfour'].map(
      (text, index) =>
        '<w:tr><w:tc><w:tcPr><w:tcW w:w="1600" w:type="dxa"/>' +
        (index === 0
          ? `<w:vMerge w:val="restart"/></w:tcPr>${merged}`
          : '<w:vMerge/></w:tcPr><w:p/>') +
        `</w:tc><w:tc><w:tcPr><w:tcW w:w="3200" w:type="dxa"/></w:tcPr>${paragraph(text, 400)}</w:tc></w:tr>`
    );
    const source =
      '<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="page" w:horzAnchor="margin" w:tblpY="1401"/>' +
      '<w:tblW w:w="4800" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="1600"/><w:gridCol w:w="3200"/></w:tblGrid>' +
      `${rows.join('')}</w:tbl>${paragraph('After')}` +
      '<w:sectPr><w:pgSz w:w="6000" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
    await checkPeers(source, mode, [['Mone', 'Mfour', 'Dfour', 'After']], {
      measurer: createFixedMeasurer(6, 12),
      checkTable(table) {
        expect(table.positioned).toBe(true);
        expect(table.box.y).toBeCloseTo(40, 5);
        expect(table.box.height).toBeCloseTo(80, 5);
      },
    });
  }
);

test('both editors move a floating row whose closing border does not fit', async () => {
  // Each 20pt minimum row (w:trHeight, CT_Height, ECMA-376 Part 1 §17.4.80) has a 1pt bottom
  // rule (w:tcBorders, CT_TcBorders, §17.4.66). The third row ends at 62.05pt, and its rule
  // does not fit on the 62.5pt page.
  const rows = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth'].map(
    (text) =>
      '<w:tr><w:trPr><w:trHeight w:val="400" w:hRule="atLeast"/></w:trPr><w:tc><w:tcPr>' +
      '<w:tcW w:w="4000" w:type="dxa"/><w:tcBorders><w:bottom w:val="single" w:sz="8"/></w:tcBorders>' +
      `</w:tcPr>${paragraph(text)}</w:tc></w:tr>`
  );
  const source =
    '<w:tbl><w:tblPr><w:tblpPr w:horzAnchor="text" w:vertAnchor="text" w:tblpX="1" w:tblpY="1"/>' +
    '<w:tblOverlap w:val="never"/><w:tblW w:w="4000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
    `<w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>${rows.join('')}</w:tbl>` +
    paragraph('Anchor') +
    '<w:sectPr><w:pgSz w:w="4000" w:h="1250"/><w:pgMar w:left="0" w:right="0" w:top="0" w:bottom="0"/></w:sectPr>';
  await checkPeers(
    source,
    15,
    [
      ['First', 'Second'],
      ['Third', 'Fourth'],
      ['Fifth', 'Sixth', 'Anchor'],
    ],
    {
      measurer: createFixedMeasurer(5, 12),
      checkTable(table) {
        expect(table.rows).toHaveLength(2);
      },
    }
  );
});

// w:tblBorders (CT_TblBorders, ECMA-376 Part 1 §17.4.38) can hide some sides of a w:tblpPr
// table (CT_TblPPr, §17.4.57). Before mode 15, only the shown rule takes half its width.
test('both editors inset only the ruled side of a floating table in mode 14', async () => {
  const cell = (text: string) => `<w:tc>${paragraph(text)}</w:tc>`;
  const source =
    '<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="text" w:horzAnchor="text" w:tblpX="1" w:tblpY="1"/>' +
    '<w:tblW w:w="4800" w:type="dxa"/><w:tblBorders><w:left w:val="single" w:sz="8"/>' +
    '<w:right w:val="nil"/><w:insideV w:val="nil"/></w:tblBorders><w:tblLayout w:type="fixed"/>' +
    '<w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar>' +
    '</w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>' +
    `<w:tr>${cell('Ruled')}${cell('Open')}</w:tr></w:tbl>` +
    paragraph('After') +
    '<w:sectPr><w:pgSz w:w="6000" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
  await checkPeers(source, 14, [['Ruled', 'Open', 'After']], {
    checkTable(table) {
      const [ruled, open] = table.rows[0]!.cells.map((item) => item.blocks[0]!.box);
      expect(table.box.x).toBeCloseTo(-0.5, 5);
      expect(ruled!.x).toBeCloseTo(0, 5);
      expect(ruled!.width).toBeCloseTo(119.5, 5);
      expect(open!.x).toBeCloseTo(119.5, 5);
      expect(open!.width).toBeCloseTo(120, 5);
    },
  });
});

// w:tblpX (CT_TblPPr, ECMA-376 Part 1 §17.4.57) places the first cell text of a mode-14 table
// with w:tblCellSpacing (CT_TblWidth, §17.4.43 and §17.4.45). Mode 15 places the outer edge.
test.each([14, 15])(
  'both editors place a floating table with cell spacing at its page offset in mode %d',
  async (mode) => {
    const spacing = '<w:tblCellSpacing w:w="20" w:type="dxa"/>';
    const rules = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
      .map((side) => `<w:${side} w:val="single" w:sz="4"/>`)
      .join('');
    const cell = (text: string) => `<w:tc>${paragraph(text)}</w:tc>`;
    const source =
      '<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="text" w:horzAnchor="page" w:tblpX="1001" w:tblpY="1"/>' +
      `<w:tblW w:w="4000" w:type="dxa"/>${spacing}<w:tblBorders>${rules}</w:tblBorders>` +
      '<w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="90" w:type="dxa"/>' +
      '<w:right w:w="90" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
      `<w:tr><w:trPr>${spacing}</w:trPr>${cell('First')}${cell('Second')}</w:tr></w:tbl>` +
      paragraph('After') +
      '<w:sectPr><w:pgSz w:w="6000" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
    await checkPeers(source, mode, [['First', 'Second', 'After']], {
      checkTable(table) {
        // The 50pt page offset is 20pt into the text column. The frame, gap, rule, and margin
        // before the first text take 0.25 + 2 + 0.5 + 4.5pt.
        const content = table.rows[0]!.cells[0]!.blocks[0]!.box;
        expect(content.x - table.box.x).toBeCloseTo(7.25, 5);
        if (mode === 14) expect(content.x).toBeCloseTo(20, 5);
        else expect(table.box.x).toBeGreaterThanOrEqual(20);
        expect(table.box.width).toBeCloseTo(200, 5);
      },
    });
  }
);
