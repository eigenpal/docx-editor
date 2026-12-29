/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { W } from './document-peer-support.ts';
import { checkPeers } from './document-form-peer-support.ts';

test('both editors keep the written stroke and reserve whole twips for each part of a double border', async () => {
  const source =
    '<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/>' +
    '<w:tblBorders><w:top w:val="double" w:sz="7"/></w:tblBorders></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc>' +
    '<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:r><w:t>Cell</w:t></w:r></w:p>' +
    '</w:tc></w:tr></w:tbl><w:p><w:r><w:t>After</w:t></w:r></w:p>';
  await checkPeers(source, 15, [['Cell', 'After']], {
    checkTable(table) {
      const cell = table.rows[0]!.cells[0]!;
      expect(cell.borders?.top).toMatchObject({ sizePt: 0.875, widthPt: 2.625 });
      expect(cell.blocks[0]!.box.y - cell.box.y).toBeCloseTo(2.55, 6);
    },
  });
});

test('both editors clear the widest bottom border after a vertical merge', async () => {
  const paragraph = (text: string) =>
    '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr>' +
    `<w:r><w:t>${text}</w:t></w:r></w:p>`;
  const row = (merge: string, text: string) =>
    `<w:tr><w:tc><w:tcPr>${merge}</w:tcPr>${paragraph('')}</w:tc><w:tc>${paragraph(text)}</w:tc></w:tr>`;
  const source =
    '<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
    row('<w:vMerge w:val="restart"/>', 'First') +
    row('<w:vMerge/>', 'Second') +
    '<w:tr><w:tc><w:tcPr><w:tcBorders><w:bottom w:val="single" w:sz="24"/></w:tcBorders></w:tcPr>' +
    `${paragraph('Short')}</w:tc><w:tc>${paragraph('Tall')}${paragraph('Last')}</w:tc></w:tr></w:tbl>` +
    paragraph('After');
  await checkPeers(source, 15, [['First', 'Second', 'Short', 'Tall', 'Last', 'After']], {
    checkTable(table) {
      const row = table.rows[2]!;
      expect(row.box.height).toBeCloseTo(27);
      expect(table.box.height).toBeCloseTo(51);
      expect(row.cells[0]!.borders?.bottom?.widthPt).toBe(3);
      expect(row.cells[1]!.borders?.bottom).toBeUndefined();
    },
  });
});

test.each(['absent', 'narrow'])(
  'both editors align the grid when the inset title’s leading border is %s',
  async (border) => {
    const titleProperties =
      border === 'absent'
        ? ''
        : '<w:tcPr><w:tcBorders><w:left w:val="single" w:sz="4"/></w:tcBorders></w:tcPr>';
    const gridX = border === 'absent' ? -3 : -2.75;
    const source =
      '<w:tbl><w:tblPr><w:tblW w:type="auto" w:w="0"/><w:tblLayout w:type="fixed"/>' +
      '<w:tblInd w:type="dxa" w:w="-60"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="360"/><w:gridCol w:w="1440"/></w:tblGrid>' +
      '<w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr>' +
      `<w:tc>${titleProperties}<w:p><w:r><w:t>Title</w:t></w:r></w:p></w:tc></w:tr>` +
      '<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:tcBorders>' +
      '<w:left w:val="single" w:sz="12"/><w:right w:val="single" w:sz="12"/>' +
      '</w:tcBorders></w:tcPr><w:p><w:r><w:t>Details</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
    await checkPeers(source, 15, [['Title', 'Details']], {
      checkTable(table) {
        expect(table.box.x).toBeCloseTo(gridX);
        expect(table.rows[0]!.cells[0]!.box.x).toBeCloseTo(gridX + 18);
        expect(table.rows[1]!.cells[0]!.box.x).toBeCloseTo(gridX);
      },
    });
  }
);

test('both editors keep labels in the same columns as the bordered row above', async () => {
  const rules = ['left', 'right', 'insideV']
    .map((side) => `<w:${side} w:val="single" w:sz="8"/>`)
    .join('');
  const cell = (label?: string) => {
    const sides = label
      ? '<w:tcBorders><w:left w:val="nil"/><w:right w:val="nil"/></w:tcBorders>'
      : '';
    return (
      `<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="1800"/>${sides}</w:tcPr>` +
      `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>${label ?? ''}</w:t></w:r></w:p></w:tc>`
    );
  };
  const inner =
    '<w:tbl><w:tblPr><w:tblW w:type="auto" w:w="0"/>' +
    `<w:tblBorders>${rules}</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr>` +
    '<w:tblGrid><w:gridCol w:w="1800"/><w:gridCol w:w="1800"/></w:tblGrid>' +
    `<w:tr>${cell()}${cell()}</w:tr><w:tr>${cell('First')}${cell('Last')}</w:tr></w:tbl>`;
  const source =
    '<w:tbl><w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid><w:tr><w:tc>' +
    `<w:p/>${inner}<w:p/></w:tc></w:tr></w:tbl>` +
    '<w:sectPr><w:pgSz w:w="6000" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
  await checkPeers(source, 15, [['First', 'Last']], {
    checkTable(table) {
      const [before, nested] = table.rows[0]!.cells[0]!.blocks;
      if (nested?.kind !== 'table') throw new Error('Missing nested table');
      expect(nested.box.x).toBeCloseTo(before!.box.x + 0.5, 5);
      for (const [index, label] of nested.rows[1]!.cells.entries()) {
        const above = nested.rows[0]!.cells[index]!;
        expect(label.box.x).toBeCloseTo(above.box.x, 5);
        expect(label.box.width).toBeCloseTo(above.box.width, 5);
      }
    },
  });
});

test('both editors align the first column with a dotted side rule and a double divider', async () => {
  const source =
    '<w:tbl><w:tblPr><w:tblW w:type="dxa" w:w="4000"/><w:tblInd w:type="dxa" w:w="108"/>' +
    '<w:tblBorders><w:left w:val="dotted" w:sz="6"/><w:insideV w:val="double" w:sz="4"/></w:tblBorders>' +
    '<w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="108" w:type="dxa"/>' +
    '<w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
    '<w:tr><w:tc><w:p><w:r><w:t>First</w:t></w:r></w:p></w:tc>' +
    '<w:tc><w:p><w:r><w:t>Last</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
  await checkPeers(source, 14, [['First', 'Last']], {
    checkTable(table) {
      expect(table.box.x).toBeCloseTo(0, 6);
      expect(table.rows[0]!.cells[0]!.blocks[0]!.box.x).toBeCloseTo(5.4, 6);
      expect(table.rows[0]!.cells[1]!.blocks[0]!.box.x).toBeCloseTo(105.4, 6);
    },
  });
});

// w:jc (CT_JcTable, ECMA-376 Part 1 §17.4.28), w:tblW (CT_TblWidth, §17.4.63) and
// w:tcBorders (CT_TcBorders, §17.4.66).
test.each(['auto', 'dxa'])(
  'both editors align text beside unequal side borders in a centered %s-width table',
  async (type) => {
    const margins = ['left', 'right'].map((s) => `<w:${s} w:w="108" w:type="dxa"/>`).join('');
    const row = (label: string, left: number, right: number) =>
      '<w:tr><w:tc><w:tcPr><w:tcW w:w="3600" w:type="dxa"/><w:tcBorders>' +
      `<w:left w:val="single" w:sz="${left}"/><w:right w:val="single" w:sz="${right}"/>` +
      `</w:tcBorders></w:tcPr><w:p><w:r><w:t>${label}</w:t></w:r></w:p></w:tc></w:tr>`;
    const source =
      `<w:tbl><w:tblPr><w:tblW w:w="${type === 'auto' ? 0 : 3600}" w:type="${type}"/>` +
      `<w:jc w:val="center"/><w:tblCellMar>${margins}</w:tblCellMar></w:tblPr>` +
      '<w:tblGrid><w:gridCol w:w="3600"/></w:tblGrid>' +
      `${row('Equal', 4, 4)}${row('Wide', 24, 8)}${row('Narrow', 4, 2)}</w:tbl><w:p/>` +
      '<w:sectPr><w:pgSz w:w="6000" w:h="6000"/>' +
      '<w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
    await checkPeers(source, 15, [['Equal', 'Wide', 'Narrow']], {
      checkTable(table) {
        expect(table.box.x).toBeCloseTo(30, 5);
        expect(table.box.width).toBeCloseTo(180, 5);
        for (const { cells } of table.rows) {
          const paragraph = cells[0]!.blocks[0]!;
          if (paragraph.kind !== 'paragraph') throw Error('Missing label');
          expect(paragraph.lines[0]!.box.x).toBeCloseTo(35.4, 5);
          expect(paragraph.lines[0]!.box.width).toBeCloseTo(169.2, 5);
        }
      },
    });
  }
);

test('both editors place section endnotes directly after the closing table in mode 14', async () => {
  const source =
    '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc>' +
    '<w:p><w:r><w:t>First</w:t><w:endnoteReference w:id="1"/></w:r></w:p>' +
    '</w:tc></w:tr></w:tbl><w:p><w:pPr><w:sectPr/></w:pPr></w:p>' +
    '<w:p><w:r><w:t>Last</w:t></w:r></w:p><w:sectPr/>';
  await checkPeers(source, 14, [['First'], ['Last']], {
    settings: '<w:endnotePr><w:pos w:val="sectEnd"/></w:endnotePr>',
    endnotes:
      `<w:endnotes xmlns:w="${W}"><w:endnote w:id="1"><w:p><w:r>` +
      '<w:endnoteRef/><w:t>Note</w:t></w:r></w:p></w:endnote></w:endnotes>',
    checkTable(table, page) {
      expect(page.endnotes?.box.y).toBeCloseTo(
        page.contentBox.y + table.box.y + table.box.height,
        5
      );
    },
  });
});

test.each(['plain', 'inserted'])(
  'both editors keep a fitted column aligned during %s label edits',
  async (kind) => {
    const cell = (twips: number, label: string, inserted = false) => {
      const run = `<w:r><w:t>${label}</w:t></w:r>`;
      const content = inserted ? `<w:ins w:id="1" w:author="A">${run}</w:ins>` : run;
      return (
        `<w:tc><w:tcPr><w:tcW w:w="${twips}" w:type="dxa"/></w:tcPr>` +
        `<w:p>${content}</w:p></w:tc>`
      );
    };
    const source =
      '<w:tbl><w:tblPr><w:tblW w:w="3000" w:type="dxa"/><w:tblBorders>' +
      '<w:left w:val="single" w:sz="12"/><w:right w:val="single" w:sz="12"/>' +
      '<w:insideV w:val="single" w:sz="12"/></w:tblBorders>' +
      '<w:tblCellMar><w:left w:type="dxa" w:w="100"/><w:right w:type="dxa" w:w="100"/></w:tblCellMar>' +
      '</w:tblPr><w:tblGrid><w:gridCol w:w="400"/><w:gridCol w:w="2600"/></w:tblGrid>' +
      `<w:tr>${cell(400, 'Identifier', kind === 'inserted')}${cell(2600, 'Value')}</w:tr></w:tbl><w:p/>`;
    await checkPeers(source, 15, [['Identifier', 'Value']], {
      checkTable(table) {
        const first = table.rows[0]!.cells[0]!;
        const paragraph = first.blocks[0]!;
        if (paragraph.kind !== 'paragraph') throw Error('Missing label');
        expect(paragraph.lines).toHaveLength(1);
        const width = paragraph.lines[0]!.spans.reduce((sum, span) => sum + span.box.width, 0);
        expect(first.box.width).toBeCloseTo(width + 10, 5);
        expect(table.box.width).toBeCloseTo(150, 5);
      },
    });
  }
);

test('both editors center the grid including a skipped trailing column', async () => {
  const cell = (text: string, extra = '') =>
    '<w:tc><w:tcPr><w:tcW w:w="4800" w:type="dxa"/>' +
    extra +
    `</w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  const source =
    '<w:tbl><w:tblPr><w:tblW w:type="auto" w:w="0"/><w:jc w:val="center"/>' +
    '<w:tblCellMar><w:left w:type="dxa" w:w="100"/><w:right w:type="dxa" w:w="100"/></w:tblCellMar>' +
    '</w:tblPr><w:tblGrid><w:gridCol w:w="4800"/><w:gridCol w:w="40"/></w:tblGrid>' +
    '<w:tr><w:trPr><w:gridAfter w:val="1"/><w:wAfter w:w="40" w:type="dxa"/></w:trPr>' +
    cell('Heading') +
    '</w:tr><w:tr><w:tblPrEx><w:tblBorders>' +
    '<w:left w:val="single" w:sz="8"/><w:right w:val="single" w:sz="8"/>' +
    '</w:tblBorders></w:tblPrEx>' +
    cell('Detail', '<w:gridSpan w:val="2"/><w:tcMar><w:left w:type="dxa" w:w="120"/></w:tcMar>') +
    '</w:tr></w:tbl><w:p/><w:sectPr><w:pgSz w:w="6000" w:h="6000"/>' +
    '<w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
  await checkPeers(source, 14, [['Heading', 'Detail']], {
    checkTable(table) {
      expect(table.box.x).toBeCloseTo(-1);
      expect(table.rows[0]!.cells[0]!.box.width).toBeCloseTo(240);
      expect(table.rows[1]!.cells[0]!.box.width).toBeCloseTo(242);
    },
  });
});

test('both editors split an odd border at the leading grid line', async () => {
  const source =
    '<w:tbl><w:tblPr><w:tblW w:type="dxa" w:w="3600"/><w:tblInd w:type="dxa" w:w="120"/>' +
    '<w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:type="dxa" w:w="0"/></w:tblCellMar>' +
    '</w:tblPr><w:tblGrid><w:gridCol w:w="3600"/></w:tblGrid><w:tr><w:tc><w:tcPr>' +
    '<w:tcBorders><w:left w:val="single" w:sz="6"/></w:tcBorders></w:tcPr>' +
    '<w:p><w:r><w:t>Item</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p/>';
  await checkPeers(source, 14, [['Item']], {
    checkTable(table) {
      const first = table.rows[0]!.cells[0]!;
      expect(table.box.x).toBeCloseTo(6 - 8 / 20);
      expect(first.borders?.left?.widthPt).toBe(0.75);
      expect(first.blocks[0]!.box.x - first.box.x).toBeCloseTo(7 / 20);
    },
  });
});

test('both editors fit a shared column as text changes in a spanning cell', async () => {
  const cell = (width: number, span: number, label: string) =>
    `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/><w:gridSpan w:val="${span}"/></w:tcPr>` +
    `<w:p><w:r><w:t>${label}</w:t></w:r></w:p></w:tc>`;
  const source =
    '<w:tbl><w:tblPr><w:tblW w:w="3600" w:type="dxa"/>' +
    '<w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="1200"/><w:gridCol w:w="1200"/><w:gridCol w:w="1200"/></w:tblGrid>' +
    `<w:tr>${cell(1500, 1, 'A')}${cell(2700, 2, 'Title')}</w:tr>` +
    `<w:tr>${cell(3000, 2, 'C')}${cell(1200, 1, 'D')}</w:tr></w:tbl>`;
  await checkPeers(source, 15, [['Title']], {
    measurer: {
      measure: (text) => text.length * 10,
      lineMetrics: () => ({ height: 14, baseline: 11 }),
    },
    checkTable(table) {
      const first = table.rows[0]!.cells;
      const second = table.rows[1]!.cells;
      expect(table.box.width).toBeCloseTo(180, 5);
      const left = first[0]!.box.width;
      const middle = second[0]!.box.width - left;
      expect(middle).toBeGreaterThan(60);
      expect(left + first[1]!.box.width).toBeCloseTo(180, 5);
    },
  });
});
