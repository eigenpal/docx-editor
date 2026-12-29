/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { createFixedMeasurer } from '../../../../core/src/layout/fixed-measurer.ts';
import { checkPeers } from './document-form-peer-support.ts';

test('both editors move a full-width heading and its anchor together after a table', async () => {
  const paragraph = (text: string, frame = '') =>
    `<w:p><w:pPr>${frame}<w:spacing w:before="0" w:after="0" w:line="400" w:lineRule="exact"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const frame = '<w:framePr w:w="4000" w:x="0" w:y="0" w:vAnchor="text" w:wrap="around"/>';
  const source =
    '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' +
    '<w:tr><w:trPr><w:trHeight w:val="2000" w:hRule="exact"/></w:trPr>' +
    `<w:tc>${paragraph('Lead')}</w:tc></w:tr></w:tbl>` +
    paragraph('Heading', frame) +
    paragraph('Subtitle', frame) +
    paragraph('Anchor') +
    paragraph('Tail') +
    '<w:sectPr><w:pgSz w:w="4800" w:h="3800"/><w:pgMar w:left="400" w:right="400" w:top="400" w:bottom="400"/></w:sectPr>';
  await checkPeers(source, 15, [['Lead'], ['Heading', 'Subtitle', 'Anchor', 'Tail']]);
});

test('both editors keep the last row inside the fixed frame at the page edge', async () => {
  const frame =
    '<w:framePr w:hRule="exact" w:h="1280" w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:x="0" w:y="500"/>';
  const paragraph = (text: string, height = 240, position = '') =>
    `<w:p><w:pPr>${position}<w:spacing w:before="0" w:after="0" w:line="${height}" w:lineRule="exact"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const table = (rows: string) =>
    '<w:tbl><w:tblPr><w:tblW w:w="5200" w:type="dxa"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="5200"/></w:tblGrid>' +
    rows +
    '</w:tbl>';
  const row = (text: string) =>
    '<w:tr><w:trPr><w:trHeight w:hRule="exact" w:val="620"/></w:trPr>' +
    `<w:tc>${paragraph(text, 240, frame)}</w:tc></w:tr>`;
  const source =
    paragraph('Lead', 2200) +
    table(row('First') + row('Last')) +
    table(`<w:tr><w:tc>${paragraph('Anchor')}</w:tc></w:tr>`) +
    paragraph('After', 120) +
    '<w:sectPr><w:pgSz w:w="6000" w:h="4400"/><w:pgMar w:left="400" w:right="400" w:top="400" w:bottom="400"/></w:sectPr>';
  await checkPeers(source, 15, [['Lead', 'First', 'Last', 'Anchor']], {
    checkTable(placed) {
      expect(placed.rows).toHaveLength(2);
      expect(placed.box.y + placed.box.height).toBeCloseTo(197, 5);
    },
  });
});

test('both editors keep a table indent inside a shared text frame', async () => {
  const frame =
    '<w:framePr w:hAnchor="page" w:vAnchor="page" w:wrap="around" w:x="900" w:y="1200"/>';
  const paragraph = (text: string) =>
    `<w:p><w:pPr>${frame}<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const cell = (text: string) => `<w:tc>${paragraph(text)}</w:tc>`;
  const source =
    paragraph('Before') +
    '<w:tbl><w:tblPr><w:tblW w:type="dxa" w:w="2400"/><w:tblInd w:type="dxa" w:w="180"/>' +
    '<w:tblLayout w:type="fixed"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="1200"/><w:gridCol w:w="1200"/></w:tblGrid>' +
    `<w:tr>${cell('Left')}${cell('Right')}</w:tr></w:tbl>` +
    paragraph('After') +
    '<w:sectPr><w:pgSz w:w="6000" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
  await checkPeers(source, 15, [['Before', 'Left', 'Right', 'After']], {
    checkTable(table) {
      expect(table.box.height).toBeCloseTo(12, 5);
      expect(table.box.y).toBeCloseTo(42, 5);
      expect(table.box.x).toBeCloseTo(24, 5);
      expect(table.rows[0]!.cells[1]!.box.x).toBeCloseTo(84, 5);
    },
  });
});

test('both editors fit an automatic table from its indented edge to the opposite margin', async () => {
  const cell = (text: string, width: number) =>
    `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>` +
    `<w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  const source =
    '<w:p><w:r><w:t>Before</w:t></w:r></w:p>' +
    '<w:tbl><w:tblPr><w:tblW w:type="auto" w:w="0"/><w:tblInd w:type="dxa" w:w="-200"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
    `<w:tr>${cell('Left', 2000)}${cell('Right', 3000)}</w:tr></w:tbl>` +
    '<w:p><w:r><w:t>After</w:t></w:r></w:p>' +
    '<w:sectPr><w:pgSz w:w="6000" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
  await checkPeers(source, 15, [['Before', 'Left', 'Right', 'After']], {
    checkTable(table) {
      expect(table.box.x).toBeCloseTo(-10, 5);
      expect(table.box.width).toBeCloseTo(250, 5);
      expect(table.rows[0]!.cells[1]!.box.x).toBeCloseTo(90, 5);
    },
  });
});

test('a bordered section mark leaves the following table in place in both editors', async () => {
  const page =
    '<w:pgSz w:w="6000" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/>';
  const border = '<w:pBdr><w:bottom w:val="single" w:sz="24" w:space="3"/></w:pBdr>';
  const source =
    '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr>' +
    '<w:r><w:t>Lead</w:t></w:r></w:p>' +
    `<w:p><w:pPr>${border}<w:sectPr>${page}</w:sectPr></w:pPr></w:p>` +
    '<w:tbl><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid>' +
    '<w:tr><w:tc><w:p><w:r><w:t>Next</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
    `<w:sectPr><w:type w:val="continuous"/>${page}</w:sectPr>`;
  await checkPeers(source, 15, [['Lead', 'Next']], {
    checkTable(table) {
      expect(table.box.y).toBeCloseTo(12, 5);
    },
  });
});

// `w:lastRenderedPageBreak` (CT_Empty, ECMA-376 Part 1 §17.3.3.13) records an earlier layout. The
// 15pt line of the empty paragraph (`w:p`, CT_P, §17.3.1.22) does not fit in the last 5pt.
test.each([
  ['no saved position', ''],
  ['a saved position', '<w:lastRenderedPageBreak/>'],
])('both editors move an empty paragraph to the next page with %s', async (_, record) => {
  const spacing =
    '<w:pPr><w:spacing w:before="0" w:after="0" w:line="300" w:lineRule="exact"/></w:pPr>';
  const source =
    '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' +
    '<w:tr><w:trPr><w:trHeight w:val="1900" w:hRule="exact"/></w:trPr>' +
    `<w:tc><w:p>${spacing}<w:r><w:t>Lead</w:t></w:r></w:p></w:tc></w:tr></w:tbl>` +
    `<w:p>${spacing}</w:p>` +
    `<w:p>${spacing}<w:r>${record}<w:t>Next</w:t></w:r></w:p>` +
    '<w:sectPr><w:pgSz w:w="4800" w:h="2800"/><w:pgMar w:left="400" w:right="400" w:top="400" w:bottom="400"/></w:sectPr>';
  await checkPeers(source, 15, [['Lead'], ['Next']], {
    checkTable(table, page) {
      expect(page.fragments).toEqual([table]);
      expect(table.box.height).toBeCloseTo(95, 5);
    },
  });
});

test('both editors clear a narrow passage beside a moving frame', async () => {
  const paragraph = (label: string, properties = '') =>
    `<w:p><w:pPr>${properties}<w:spacing w:line="240" w:lineRule="exact" w:before="0" w:after="0"/></w:pPr><w:r><w:t>${label}</w:t></w:r></w:p>`;
  const source =
    '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr>' +
    `<w:tc>${paragraph('Lead')}</w:tc></w:tr></w:tbl>` +
    paragraph(
      'Frame',
      '<w:framePr w:w="3400" w:h="800" w:hRule="exact" w:x="0" w:y="0" w:vAnchor="text" w:wrap="around"/>'
    ) +
    paragraph('Next') +
    '<w:sectPr><w:pgSz w:w="5200" w:h="5000"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
  await checkPeers(source, 14, [['Lead', 'Frame', 'Next']], {
    checkTable(table, page) {
      const after = page.fragments.at(-1)!;
      if (after.kind !== 'paragraph') throw new Error('Missing anchor');
      expect(after.lines[0]!.box.y).toBeCloseTo(table.box.y + table.box.height + 40, 4);
    },
  });
});

test('both editors center the outside edges of a percentage table with unequal borders', async () => {
  const paragraph = (label: string) => `<w:p><w:r><w:t>${label}</w:t></w:r></w:p>`;
  const source =
    paragraph('Before') +
    '<w:tbl><w:tblPr><w:tblW w:type="pct" w:w="2500"/><w:jc w:val="center"/>' +
    '<w:tblBorders><w:left w:val="single" w:sz="24"/><w:right w:val="single" w:sz="4"/>' +
    '<w:insideV w:val="single" w:sz="8"/></w:tblBorders></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="1200"/><w:gridCol w:w="1200"/></w:tblGrid>' +
    `<w:tr><w:tc>${paragraph('Left')}</w:tc><w:tc>${paragraph('Right')}</w:tc></w:tr></w:tbl>` +
    paragraph('After') +
    '<w:sectPr><w:pgSz w:w="6000" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
  await checkPeers(source, 15, [['Before', 'Left', 'Right', 'After']], {
    checkTable(table) {
      expect(table.box.width).toBeCloseTo((240 - 1.5 - 0.25) / 2, 5);
      const left = table.box.x - 1.5;
      const right = table.box.x + table.box.width + 0.25;
      expect((left + right) / 2).toBeCloseTo(120, 5);
    },
  });
});

test('both editors center a fixed floating grid with a thin divider', async () => {
  const paragraph = (label: string) => `<w:p><w:r><w:t>${label}</w:t></w:r></w:p>`;
  const source =
    paragraph('Before') +
    '<w:tbl><w:tblPr><w:tblpPr w:horzAnchor="margin" w:tblpXSpec="center" w:tblpY="20"/>' +
    '<w:tblW w:type="dxa" w:w="2400"/><w:tblLayout w:type="fixed"/>' +
    '<w:tblBorders><w:left w:val="single" w:sz="16"/><w:right w:val="single" w:sz="16"/>' +
    '<w:insideV w:val="single" w:sz="4"/></w:tblBorders>' +
    '<w:tblCellMar><w:left w:type="dxa" w:w="0"/></w:tblCellMar></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="1200"/><w:gridCol w:w="1200"/></w:tblGrid>' +
    `<w:tr><w:tc>${paragraph('Left')}</w:tc><w:tc>${paragraph('Right')}</w:tc></w:tr></w:tbl>` +
    paragraph('After') +
    '<w:sectPr><w:pgSz w:w="6000" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
  for (const mode of [14, 15]) {
    await checkPeers(source, mode, [['Before', 'Left', 'Right', 'After']], {
      checkTable(table) {
        expect(table.box.x).toBeCloseTo(60, 6);
        const [left, right] = table.rows[0]!.cells;
        expect(left!.blocks[0]!.box.x).toBeCloseTo(61, 6);
        expect(right!.blocks[0]!.box.x).toBeCloseTo(120.25, 6);
      },
    });
  }
});

test('two editors keep a fixed percentage column beside an automatic column', async () => {
  const source =
    '<w:tbl><w:tblPr><w:tblW w:type="pct" w:w="5000"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid>' +
    '<w:tr><w:tc><w:tcPr><w:tcW w:type="pct" w:w="1250"/></w:tcPr>' +
    '<w:p><w:r><w:t>Key</w:t></w:r></w:p></w:tc>' +
    '<w:tc><w:p><w:r><w:t>Value</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
    '<w:sectPr><w:pgSz w:w="5600" w:h="4000"/><w:pgMar w:left="400" w:right="400" w:top="400" w:bottom="400"/></w:sectPr>';
  await checkPeers(source, 15, [['Key', 'Value']], {
    checkTable(table) {
      expect(table.rows[0]!.cells.map((cell) => cell.box.width)).toEqual([60, 180]);
    },
  });
});

test('both editors keep a label on one line beside percentage and automatic cells', async () => {
  const source =
    '<w:tbl><w:tblPr><w:tblW w:type="pct" w:w="5000"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol/><w:gridCol/><w:gridCol/></w:tblGrid><w:tr>' +
    '<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="800"/></w:tcPr><w:p><w:r><w:t>Team name</w:t></w:r></w:p></w:tc>' +
    '<w:tc><w:tcPr><w:tcW w:type="pct" w:w="1000"/></w:tcPr><w:p><w:r><w:t>Rate</w:t></w:r></w:p></w:tc>' +
    '<w:tc><w:p><w:r><w:t>Value</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
    '<w:sectPr><w:pgSz w:w="10000" w:h="6800"/><w:pgMar w:left="1000" w:right="1000" w:top="900" w:bottom="900"/></w:sectPr>';
  await checkPeers(source, 15, [['Rate', 'Value']], {
    checkTable(table) {
      const label = table.rows[0]!.cells[0]!.blocks[0]!;
      if (label.kind !== 'paragraph') throw new Error('Missing label');
      expect(label.lines).toHaveLength(1);
    },
  });
});

test.each([
  ['an empty final paragraph', '', 20, 720],
  ['a paragraph on the divider', '', 20, 400],
  ['a preserved space', '<w:r><w:t xml:space="preserve"> </w:t></w:r>', 36, 720],
  ['a paragraph mark', '</w:p><w:p>', 36, 720],
] as const)(
  'both editors keep the width of a cell with %s',
  async (_title, content, width, left) => {
    const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
    const source =
      '<w:tbl><w:tblPr><w:tblW w:type="dxa" w:w="4800"/><w:tblCellMar>' +
      '<w:left w:type="dxa" w:w="0"/><w:right w:type="dxa" w:w="0"/></w:tblCellMar></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="400"/><w:gridCol w:w="4400"/></w:tblGrid>' +
      '<w:tr><w:tc><w:tcPr><w:tcW w:w="400" w:type="dxa"/></w:tcPr>' +
      `<w:p><w:pPr><w:ind w:left="${left}"/></w:pPr>${content}</w:p></w:tc>` +
      '<w:tc><w:tcPr><w:tcW w:w="4400" w:type="dxa"/></w:tcPr>' +
      `${p('Label')}</w:tc></w:tr></w:tbl>${p('After')}` +
      '<w:sectPr><w:pgSz w:w="6000" w:h="4100"/>' +
      '<w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
    await checkPeers(source, 15, [['Label', 'After']], {
      measurer: createFixedMeasurer(6, 12),
      checkTable(table) {
        const [first, second] = table.rows[0]!.cells;
        expect(first!.box.width).toBeCloseTo(width, 5);
        expect(second!.box.x).toBeCloseTo(width, 5);
        const paragraph = first!.blocks[0]!;
        if (paragraph.kind !== 'paragraph') throw Error('Missing cell paragraph');
        if (!content) expect(paragraph.lines[0]!.contentX).toBeLessThan(second!.box.x);
        else expect(paragraph.lines[0]!.contentX).toBeLessThanOrEqual(second!.box.x);
      },
    });
  }
);
