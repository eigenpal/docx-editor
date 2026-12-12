/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { OFFICE, VML, WORD_VML } from '../../../../core/src/store/package/legacy-vml-values.ts';
import { FORMAT_DEFAULT_LATIN_FAMILY } from '../../../../core/src/store/package/default-font-faces.ts';
import {
  autoSpacingSfntFixture,
  resolveMetricFixture,
} from '../../../../core/src/layout/__tests__/fixtures/sfnt-auto-spacing-fixture.ts';
import { cjkLineMetrics } from '../../../../core/src/layout/cjk-line-metrics.ts';
import { createFixedMeasurer } from '../../../../core/src/layout/fixed-measurer.ts';
import { regularFaceBytes } from '../../../../core/src/layout/__tests__/fixtures/layout-shaping.ts';
import { createSessionExportShaping } from '../../../../core/src/export/shared-export-shaping.ts';
import { expect, test } from 'bun:test';
import { installHyphenation } from '../../hyphenation/index.ts';
import { PACKAGE_PATTERNS } from '../../hyphenation/__tests__/package-patterns.ts';
import {
  installHyphenationProvider,
  prepareLayoutFontConfiguration,
  sha256FontBytes,
} from '@docx-editor.dev/core/layout';
import { W, R } from './document-peer-support.ts';
import { checkPeers } from './document-form-peer-support.ts';

const page =
  '<w:pgSz w:w="6000" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/>';
const p = (text: string, height = 14) =>
  `<w:p><w:pPr><w:spacing w:after="0" w:before="0" w:line="${height * 20}" w:lineRule="exact"/></w:pPr><w:r><w:t>${text.replaceAll('\n', '</w:t><w:br/><w:t>')}</w:t></w:r></w:p>`;

test('two editors share a source selection across expanded small capitals', async () => {
  const bytes = regularFaceBytes();
  const prepared = prepareLayoutFontConfiguration({
    epoch: 1,
    maxFontBytes: 2_000_000,
    sources: [
      {
        request: { family: 'Body', weight: 400, style: 'normal' },
        id: 'body',
        bytes,
        hash: sha256FontBytes(bytes),
        faceIndex: 0,
      },
    ],
    defaultFont: { family: 'Body', sizeHalfPoints: 18 },
  });
  const measurer = (await createSessionExportShaping(prepared)).createMeasurer();
  const form =
    p('Before') +
    '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc>' +
    '<w:p><w:r><w:rPr><w:rFonts w:ascii="Body" w:hAnsi="Body"/><w:sz w:val="18"/>' +
    '<w:smallCaps/></w:rPr><w:t>maßstab</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
    p('After') +
    `<w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['maßstab']], {
    measurer,
    checkTable(table) {
      const block = table.rows[0]!.cells[0]!.blocks[0]!;
      if (block.kind !== 'paragraph') throw Error('Missing paragraph');
      for (const span of block.lines[0]!.spans) {
        expect(span.style.smallCaps).toBe(true);
        let width = 0;
        // The other editor inserts a capital. Keep kerning within each size.
        for (const part of span.text.match(/\p{Ll}+|\p{Lu}+/gu) ?? []) {
          const capitals = part.toUpperCase();
          const fontSizePt = part === capitals ? 9 : 7;
          width += measurer.measure(capitals, { ...span.style, smallCaps: false, fontSizePt });
        }
        expect(span.box.width).toBeCloseTo(width, 2);
      }
    },
  });
});

// The 145 pt body holds the float and the 84 pt line, then the anchor opens page two.
// The next section opens with two lines that must move together to page three.
const body =
  p('Earlier', 84) +
  '<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="page" w:tblpY="601"/><w:tblW w:w="4800" w:type="dxa"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="1120" w:hRule="exact"/></w:trPr>' +
  `<w:tc>${p('Cell')}</w:tc></w:tr></w:tbl>` +
  p('Anchor') +
  p('Before', 112) +
  `<w:p><w:pPr><w:sectPr>${page}</w:sectPr></w:pPr></w:p>` +
  p('First\nSecond') +
  p('End', 112) +
  '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' +
  `<w:p><w:r><w:rPr><w:rFonts w:ascii="${FORMAT_DEFAULT_LATIN_FAMILY}"/><w:w w:val="99"/></w:rPr><w:t>Scaled</w:t></w:r></w:p>` +
  `<w:sectPr><w:type w:val="continuous"/>${page}</w:sectPr>`;

test('two editors keep the same page breaks after concurrent edits and reopen', async () => {
  await checkPeers(body, 11, [['Earlier'], ['Anchor'], ['First'], ['Scaled']]);
});

test('two editors move the last cell line when only the closing border exceeds the page', async () => {
  const rule = 'w:val="single" w:sz="4"';
  const form =
    p('Lead', 102.25) +
    '<w:tbl><w:tblPr><w:tblW w:w="4800" w:type="dxa"/>' +
    `<w:tblBorders><w:top ${rule}/><w:bottom ${rule}/><w:insideH ${rule}/></w:tblBorders>` +
    '</w:tblPr><w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid>' +
    `<w:tr><w:tc>${p('First')}${p('Middle')}${p('Last')}</w:tc></w:tr>` +
    `<w:tr><w:tc>${p('After')}</w:tc></w:tr></w:tbl><w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [
    ['First', 'Middle'],
    ['Last', 'After'],
  ]);
});

test('two editors leave room for the last border below a short first row', async () => {
  // The body holds 145 pt. The 2 pt bottom border moves the last paragraph to page two.
  const exact = '<w:trHeight w:hRule="exact" w:val="400"/>';
  const form =
    p('Lead', 90) +
    '<w:tbl><w:tblPr><w:tblW w:w="4800" w:type="dxa"/><w:tblLayout w:type="fixed"/>' +
    '<w:tblBorders><w:bottom w:val="single" w:sz="16"/></w:tblBorders></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>' +
    `<w:tr><w:trPr><w:gridAfter w:val="1"/>${exact}</w:trPr><w:tc>${p('Cell')}</w:tc></w:tr>` +
    `<w:tr><w:trPr>${exact}</w:trPr><w:tc>${p('Last')}</w:tc><w:tc>${p('Value')}</w:tc></w:tr></w:tbl>` +
    p('After') +
    `<w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['Cell', 'Last'], ['After']]);
});

test('both editors keep the gap above a section mark at a table edge', async () => {
  // The 4 pt gap puts the last line beyond the 145 pt body.
  const form =
    p('Lead', 94) +
    '<w:tbl><w:tblPr><w:tblW w:w="4800" w:type="dxa"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid>' +
    '<w:tr><w:trPr><w:trHeight w:val="400" w:hRule="exact"/></w:trPr>' +
    `<w:tc>${p('Cell')}</w:tc></w:tr></w:tbl>` +
    '<w:p><w:pPr><w:spacing w:before="80" w:after="0" w:line="280" w:lineRule="exact"/>' +
    `<w:sectPr>${page}</w:sectPr></w:pPr></w:p>` +
    p('After') +
    `<w:sectPr><w:type w:val="continuous"/>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['Cell'], ['After']]);
});

test('two editors center the table above a paragraph with a leading page break', async () => {
  const form =
    '<w:tbl><w:tblPr><w:tblW w:w="4800" w:type="dxa"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid>' +
    '<w:tr><w:trPr><w:trHeight w:val="400" w:hRule="exact"/></w:trPr>' +
    `<w:tc>${p('Cell')}</w:tc></w:tr></w:tbl>` +
    p('After').replace('<w:t>', '<w:br w:type="page"/><w:t>') +
    `<w:sectPr>${page}<w:vAlign w:val="center"/></w:sectPr>`;
  await checkPeers(form, 14, [['Cell'], ['After']], { centered: true });
});

test('both editors preserve the column grid across a full-width gap in the side borders', async () => {
  const rule = 'w:val="single" w:sz="4"';
  const row = (text: string) => `<w:tr><w:tc>${p(text)}</w:tc><w:tc>${p('Value')}</w:tc></w:tr>`;
  const form =
    '<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/>' +
    `<w:tblBorders><w:left ${rule}/><w:right ${rule}/><w:insideV ${rule}/></w:tblBorders>` +
    '</w:tblPr><w:tblGrid><w:gridCol w:w="2395"/><w:gridCol w:w="2395"/></w:tblGrid>' +
    row('First') +
    '<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:tcBorders><w:left w:val="nil"/>' +
    '<w:right w:val="nil"/></w:tcBorders></w:tcPr><w:p/></w:tc></w:tr>' +
    row('Last') +
    `</w:tbl><w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['First', 'Last']], {
    checkTable: (table) => expect(table.box.width).toBeCloseTo(239.5, 3),
  });
});

test('both editors align a wide percentage table with its open leading edge', async () => {
  const rule = 'w:val="single" w:sz="12"';
  const form =
    '<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="pct"/><w:tblInd w:w="-360" w:type="dxa"/>' +
    `<w:tblBorders><w:left ${rule}/><w:right ${rule}/><w:insideV w:val="single" w:sz="4"/></w:tblBorders>` +
    '</w:tblPr><w:tblGrid><w:gridCol w:w="2880"/><w:gridCol w:w="2880"/></w:tblGrid>' +
    '<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:tcBorders><w:left w:val="nil"/>' +
    `<w:right w:val="nil"/></w:tcBorders></w:tcPr>${p('First')}</w:tc></w:tr>` +
    `<w:tr><w:tc>${p('Last')}</w:tc><w:tc>${p('Value')}</w:tc></w:tr></w:tbl>` +
    `<w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['First', 'Last']], {
    checkTable(table) {
      expect(table.box.width).toBeCloseTo(288, 3);
      expect(table.box.x).toBeCloseTo(-18, 3);
      const label = table.rows[1]!.cells[0]!.blocks[0]!;
      if (label.kind !== 'paragraph') throw new Error('Missing ruled cell label');
      expect(label.lines[0]!.box.x).toBeCloseTo(-17.25, 3);
    },
  });
});

test('both editors keep the column width beside a blank cell with an end indent', async () => {
  const form =
    '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="480"/><w:gridCol w:w="1920"/></w:tblGrid>' +
    '<w:tr><w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/></w:tcPr>' +
    p('First') +
    '</w:tc><w:tc><w:tcPr><w:tcW w:w="480" w:type="dxa"/></w:tcPr>' +
    '<w:p><w:pPr><w:ind w:right="1440"/></w:pPr></w:p></w:tc>' +
    '<w:tc><w:tcPr><w:tcW w:w="1920" w:type="dxa"/></w:tcPr>' +
    p('Last') +
    `</w:tc></w:tr></w:tbl><w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['First', 'Last']], {
    checkTable(table) {
      const [first, blank, last] = table.rows[0]!.cells;
      expect(first!.box.width).toBeCloseTo(120, 3);
      expect(blank!.box.width).toBeCloseTo(24, 3);
      expect(last!.box.x).toBeCloseTo(144, 3);
    },
  });
});

test('both editors wrap a second column around a table anchored in the first column', async () => {
  const form =
    '<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="text" w:tblpY="0" w:horzAnchor="margin" w:tblpX="2640"/>' +
    '<w:tblW w:type="dxa" w:w="2160"/></w:tblPr><w:tblGrid><w:gridCol w:w="2160"/></w:tblGrid>' +
    '<w:tr><w:trPr><w:trHeight w:val="800" w:hRule="exact"/></w:trPr>' +
    `<w:tc>${p('Cell')}</w:tc></w:tr></w:tbl>` +
    p('First') +
    '<w:p><w:r><w:br w:type="column"/></w:r></w:p>' +
    p('Last') +
    `<w:sectPr>${page}<w:cols w:num="2" w:space="480"/></w:sectPr>`;
  await checkPeers(form, 15, [['First', 'Last']], {
    checkTable(table, sheet) {
      const last = sheet.fragments.at(-1)!;
      expect(last.kind).toBe('paragraph');
      expect(last.box.x).toBeCloseTo(132, 3);
      expect(last.box.y).toBeGreaterThanOrEqual(table.box.y + table.box.height);
    },
  });
});

test('both editors wrap the second column around a shared page frame', async () => {
  const frame =
    '<w:framePr w:vAnchor="page" w:hAnchor="page" w:x="3240" w:y="600" w:w="2160" w:wrap="around"/>';
  const framed = (text: string) => p(text, 12).replace('<w:pPr>', '<w:pPr>' + frame);
  const form =
    framed('Title') +
    '<w:tbl><w:tblPr><w:tblW w:w="2160" w:type="dxa"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="2160"/></w:tblGrid>' +
    `<w:tr><w:tc>${framed('Cell')}</w:tc></w:tr></w:tbl>` +
    framed('Caption') +
    p('First', 12) +
    '<w:p><w:r><w:br w:type="column"/></w:r></w:p>' +
    p('Last', 12) +
    `<w:sectPr>${page}<w:cols w:num="2" w:space="480"/></w:sectPr>`;
  await checkPeers(form, 15, [['Title', 'Cell', 'Last']], {
    measurer: createFixedMeasurer(6, 12),
    checkTable(table, sheet) {
      expect(table.box.x).toBeCloseTo(132, 4);
      expect(table.box.y).toBeCloseTo(12, 4);
      const last = sheet.fragments.at(-1)!;
      expect(last.box.x).toBeCloseTo(132, 4);
      expect(last.box.y).toBeGreaterThanOrEqual(36);
    },
  });
});

test('both editors keep a table between the paragraphs of a shared frame', async () => {
  const frame =
    '<w:framePr w:vAnchor="page" w:hAnchor="page" w:x="600" w:y="960" w:w="2400" w:wrap="around"/>';
  const framed = (text: string) => p(text, 12).replace('<w:pPr>', '<w:pPr>' + frame);
  const table =
    '<w:tbl><w:tblPr><w:tblW w:w="2400" w:type="dxa"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid>' +
    `<w:tr><w:tc>${framed('Cell')}</w:tc></w:tr></w:tbl>`;
  const form =
    framed('Title') + table + framed('Last') + p('Anchor', 12) + `<w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['Title', 'Cell', 'Last']], {
    measurer: createFixedMeasurer(6, 12),
    checkTable(table, sheet) {
      const within = sheet.fragments.flatMap((fragment) =>
        fragment.kind === 'paragraph' && fragment.positionedFrame ? [fragment] : []
      );
      expect(within).toHaveLength(2);
      expect(sheet.fragments.indexOf(within[0]!)).toBeLessThan(sheet.fragments.indexOf(table));
      expect(sheet.fragments.indexOf(within[1]!)).toBeGreaterThan(sheet.fragments.indexOf(table));
      expect(within[0]!.lines[0]!.box.y).toBeCloseTo(18, 4);
      expect(table.box.y).toBeCloseTo(30, 4);
      expect(within[1]!.lines[0]!.box.y).toBeCloseTo(30 + table.box.height, 4);
      expect(within[0]!.positionedFrame!.groupId).toBe(within[1]!.positionedFrame!.groupId);
    },
  });
});

test('both editors keep the final tab pair with its right-aligned label', async () => {
  const line = (label: string, tabs: number) =>
    '<w:p><w:pPr><w:tabs><w:tab w:val="center" w:pos="2400"/>' +
    '<w:tab w:val="right" w:pos="4800"/></w:tabs></w:pPr>' +
    `<w:r><w:t>${label}</w:t><w:tab/></w:r><w:r>${'<w:tab/>'.repeat(tabs - 1)}<w:t>Page</w:t></w:r></w:p>`;
  const term = 'x'.repeat(38);
  const text =
    line('x'.repeat(24), 2) +
    line('Short', 4) +
    `<w:p><w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t xml:space="preserve">${term} </w:t></w:r>` +
    '<w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t>-beta</w:t></w:r></w:p>';
  const form =
    '<w:tbl><w:tblPr><w:tblW w:w="4800" w:type="dxa"/><w:tblLayout w:type="fixed"/>' +
    '<w:tblCellMar><w:left w:type="dxa" w:w="0"/><w:right w:type="dxa" w:w="0"/></w:tblCellMar>' +
    '</w:tblPr><w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid>' +
    `<w:tr><w:tc>${text}</w:tc></w:tr></w:tbl><w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['Page', 'Page', 'beta']], {
    measurer: createFixedMeasurer(6, 12),
    checkTable(table) {
      const blocks = table.rows[0]!.cells[0]!.blocks;
      const lines = blocks.map((block) => {
        if (block.kind !== 'paragraph') throw Error('Expected a paragraph');
        return block.lines.map((line) => line.spans.map((span) => span.text).join(''));
      });
      // Undo can add one character before the hyphen. Each line fits 40.
      const prefix = lines[2]!.join('').split(' -')[0]!;
      expect(lines).toEqual([
        [expect.any(String), '\t\tPage'],
        ['Short\t', '\t', '\t\tPage'],
        prefix.length + 2 <= 40 ? [prefix + ' -', 'beta'] : [prefix + ' ', '-beta'],
      ]);
      for (const block of blocks.slice(0, 2)) {
        if (block.kind !== 'paragraph') throw Error('Expected a paragraph');
        const label = block.lines.at(-1)!.spans.at(-1)!;
        expect(label.box.x + label.box.width).toBeCloseTo(table.box.x + 240, 5);
      }
    },
  });
});

test('both editors preserve column positions when a row clears the table borders', async () => {
  const row = (text: string, rules = '') =>
    `<w:tr>${rules}<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/></w:tcPr>${p(text)}</w:tc>` +
    `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/></w:tcPr>${p('Value')}</w:tc></w:tr>`;
  const form =
    '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblInd w:type="dxa" w:w="108"/>' +
    '<w:tblBorders><w:left w:val="single" w:sz="4"/><w:right w:val="single" w:sz="4"/></w:tblBorders>' +
    '<w:tblCellMar><w:left w:type="dxa" w:w="108"/><w:right w:type="dxa" w:w="108"/></w:tblCellMar>' +
    '</w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>' +
    row('First') +
    row(
      'Last',
      '<w:tblPrEx><w:tblBorders><w:left w:val="none"/><w:right w:val="nil"/></w:tblBorders></w:tblPrEx>'
    ) +
    `</w:tbl><w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 14, [['First', 'Last']], {
    checkTable(table) {
      expect(table.box.x).toBeCloseTo(0, 4);
      for (const row of table.rows) expect(row.cells[1]!.box.x).toBeCloseTo(120, 4);
    },
  });
});

test('both editors keep the fitted percentage columns under a spanning cell', async () => {
  const form =
    '<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="960"/><w:gridCol w:w="1440"/><w:gridCol w:w="2400"/></w:tblGrid>' +
    `<w:tr><w:tc><w:tcPr><w:tcW w:w="864" w:type="dxa"/></w:tcPr>${p('First')}</w:tc>` +
    '<w:tc><w:tcPr><w:gridSpan w:val="2"/><w:tcW w:w="3456" w:type="dxa"/></w:tcPr>' +
    `${p('Last')}</w:tc></w:tr></w:tbl><w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['First', 'Last']], {
    checkTable(table) {
      const [first, last] = table.rows[0]!.cells;
      expect(first!.box.width).toBeCloseTo(48, 3);
      expect(last!.box.width).toBeCloseTo(192, 3);
    },
  });
});

test.each([
  [false, false],
  [true, false],
  [false, true],
])(
  'two editors keep overlapping merges across a page break (borders %p, mixed heights %p)',
  async (bordered, mixed) => {
    const top = (size: number) => (bordered ? `<w:top w:val="single" w:sz="${size}"/>` : '');
    const cell = (text: string, merge = '') =>
      `<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="1600"/>${merge}</w:tcPr>${text}</w:tc>`;
    const head = (name: string, count: number) =>
      cell(
        Array.from({ length: count }, (_, i) => p(name + i)).join(''),
        `<w:vMerge w:val="restart"/><w:tcBorders>${top(12)}</w:tcBorders>`
      );
    const next = cell('<w:p/>', '<w:vMerge/>');
    const rows = Array.from({ length: 7 }, (_, i) => {
      const first = i === 0 ? head('Outer', mixed ? 13 : 6) : next;
      const second =
        i === 2
          ? head('Inner', mixed ? 9 : 4)
          : i > 2 && (mixed || i < 6)
            ? next
            : cell(p('Cell' + i));
      const sizing =
        mixed && i === 0
          ? '<w:trHeight w:val="480" w:hRule="exact"/>'
          : '<w:cantSplit/><w:trHeight w:val="480"/>';
      return `<w:tr><w:trPr>${sizing}</w:trPr>` + first + second + cell(p('Row' + i)) + '</w:tr>';
    });
    const form =
      p('Lead', bordered ? 66 : 70) +
      `<w:tbl><w:tblPr><w:tblBorders>${top(18)}</w:tblBorders>` +
      '<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>' +
      '<w:gridCol w:w="1600"/>'.repeat(3) +
      '</w:tblGrid>' +
      rows.join('') +
      `</w:tbl>${p('After')}<w:sectPr>${page}</w:sectPr>`;
    await checkPeers(form, 15, [
      ['Outer4', 'Inner0', 'Row2'],
      ['Outer5', 'Inner1', 'Row3', 'After'],
    ]);
  }
);

test('two editors keep table cells and kept paragraphs aligned after edits', async () => {
  const rule = (side: string) => `<w:${side} w:val="single" w:sz="8"/>`;
  const cell = (text: string) =>
    `<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="2350"/></w:tcPr>${p(text).replace('<w:r>', '<w:r><w:rPr><w:b/><w:i/></w:rPr>')}</w:tc>`;
  const form =
    p('Lead', 70) +
    '<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="text" w:tblpY="21"/><w:tblW w:w="4800" w:type="dxa"/>' +
    `<w:tblBorders>${rule('left')}${rule('right')}</w:tblBorders></w:tblPr>` +
    '<w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="800"/></w:trPr>' +
    `<w:tc><w:tcPr><w:hideMark/></w:tcPr>${p('Cell\n')}</w:tc></w:tr></w:tbl>` +
    p('Anchor', 28).replace('<w:pPr>', '<w:pPr><w:keepNext/>') +
    p('Follow', 28) +
    '<w:tbl><w:tblPr><w:tblW w:w="4700" w:type="dxa"/><w:tblInd w:w="200" w:type="dxa"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="2350"/><w:gridCol w:w="2350"/></w:tblGrid>' +
    `<w:tr>${cell('Field')}${cell('_'.repeat(45))}</w:tr></w:tbl><w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [
    ['Lead', 'Cell'],
    ['Anchor', 'Follow', 'Field'],
  ]);
});

test('two editors keep legacy rows together across a page break', async () => {
  const cell = (t: string) => `<w:tc>${p(t)}</w:tc>`;
  const rows =
    '<w:tbl><w:tblPr><w:tblW w:type="auto" w:w="0"/><w:tblInd w:w="0" w:type="dxa"/>' +
    '<w:tblCellMar><w:left w:type="dxa" w:w="60"/><w:right w:type="dxa" w:w="60"/></w:tblCellMar></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="3280"/><w:gridCol w:w="1640"/></w:tblGrid>' +
    `<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>${p('Lead', 100)}</w:tc></w:tr>` +
    `<w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr>${p('Label')}</w:tc>` +
    cell('First\nSecond\nThird\nFourth') +
    '</w:tr>' +
    '<w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc>' +
    cell('Last') +
    '</w:tr></w:tbl>';
  await checkPeers(rows + `<w:sectPr>${page}</w:sectPr>`, 14, [['Lead'], ['First', 'Last']]);
});

const picture = (id: number, anchor: boolean) => {
  const type = anchor ? 'anchor' : 'inline';
  const offset = anchor
    ? '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>25400</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>12700</wp:posOffset></wp:positionV>'
    : '';
  const flags = anchor
    ? ' simplePos="0" relativeHeight="3" behindDoc="1" locked="0" layoutInCell="1" allowOverlap="1"'
    : '';
  return (
    `<w:r>${anchor ? '' : '<w:rPr><w:position w:val="-12"/></w:rPr>'}<w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<wp:${type}${flags}>${offset}<wp:extent cx="254000" cy="254000"/>${anchor ? '<wp:wrapNone/>' : ''}<wp:docPr id="${id}" name="Picture"/>` +
    '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="Picture"/><pic:cNvPicPr/></pic:nvPicPr>' +
    '<pic:blipFill><a:blip r:embed="pic"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:ext cx="254000" cy="254000"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr>' +
    `</pic:pic></a:graphicData></a:graphic></wp:${type}></w:drawing></w:r>`
  );
};

test('both editors wrap tabs that follow a full-width inline picture', async () => {
  const wide = picture(1, false).replaceAll('cx="254000"', 'cx="3048000"');
  const form =
    p('Label') +
    '<w:p><w:pPr><w:tabs><w:tab w:val="right" w:pos="4800"/></w:tabs></w:pPr>' +
    wide +
    '<w:r><w:tab/><w:tab/></w:r></w:p>' +
    `${p('After')}<w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 14, [['Label', 'After']], { pictures: 'edge' });
});

test('two editors place frame pictures and lowered inline pictures after reconnection', async () => {
  const form =
    '<w:p><w:pPr><w:framePr w:x="3000" w:y="200" w:w="1000" w:h="1000" w:hRule="exact" w:wrap="none"/></w:pPr>' +
    picture(1, true) +
    '</w:p><w:p><w:pPr><w:spacing w:line="180" w:lineRule="auto"/></w:pPr><w:r><w:t>Mixed</w:t></w:r>' +
    picture(2, false) +
    '</w:p>' +
    '<w:p><w:pPr><w:rPr><w:rStyle w:val="Hide"/></w:rPr></w:pPr><w:r><w:rPr><w:rStyle w:val="Hide"/></w:rPr><w:t>Hint</w:t></w:r></w:p>' +
    `<w:p><w:r><w:pict xmlns:v="${VML}" xmlns:w10="${WORD_VML}">` +
    '<v:shape style="position:absolute;margin-left:40pt;margin-top:16pt;width:120pt;height:.1pt;z-index:-25;mso-position-horizontal-relative:page" coordorigin="0,0" coordsize="2400,0" path="m0,0r2400,e" filled="f" strokeweight=".5pt">' +
    '<v:path arrowok="t"/><w10:wrap type="topAndBottom" anchorx="page"/></v:shape></w:pict></w:r></w:p>' +
    p('After') +
    `<w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['Mixed', 'After']], { pictures: 'frame' });
});

test('both editors keep the picture above a covered paragraph mark', async () => {
  const form =
    p('Label') +
    `<w:p><w:pPr><w:spacing w:before="60"/></w:pPr>${picture(1, true)}</w:p>` +
    '<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="page" w:tblpY="1040"/><w:tblW w:w="4800" w:type="dxa"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:hRule="exact" w:val="800"/></w:trPr>' +
    `<w:tc>${p('Cell')}</w:tc></w:tr></w:tbl>${p('After')}<w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['Label', 'Cell', 'After']], { pictures: 'above' });
});

test('two editors place pictures beside a square in an older form', async () => {
  const square = picture(1, true)
    .replace('behindDoc="1"', 'behindDoc="0"')
    .replace('<wp:wrapNone/>', '<wp:wrapSquare wrapText="largest"/>');
  const form =
    '<w:p>' +
    square +
    picture(2, true) +
    '</w:p>' +
    '<w:tbl><w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid><w:tr><w:tc>' +
    '<w:p><w:r><w:rPr><w:lang w:val="fr-FR" w:eastAsia="zh-CN"/></w:rPr><w:t>Label.</w:t></w:r></w:p>' +
    '</w:tc></w:tr></w:tbl>' +
    '<w:p><w:pPr><w:jc w:val="both"/></w:pPr><w:r><w:t>Costs for the project&#160;? Include the budget and a breakdown of all expenses.</w:t></w:r></w:p>' +
    p('After') +
    `<w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 12, [['Label.', 'After']], { pictures: 'square' });
});

test.each(['top', 'center', 'bottom'])(
  'both editors wrap an earlier label beside a cell picture with %s alignment',
  async (alignment) => {
    const square = picture(1, true)
      .replace('behindDoc="1"', 'behindDoc="0"')
      .replace('<wp:wrapNone/>', '<wp:wrapSquare wrapText="bothSides"/>')
      .replace(
        'relativeFrom="paragraph"><wp:posOffset>12700</wp:posOffset>',
        `relativeFrom="margin"><wp:align>${alignment}</wp:align>`
      )
      .replaceAll('cy="254000"', 'cy="762000"');
    const form =
      '<w:tbl><w:tblPr><w:tblW w:w="4800" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid>' +
      `<w:tr><w:tc>${p('Label')}<w:p>${square}</w:p></w:tc></w:tr></w:tbl>${p('After')}<w:sectPr>${page}</w:sectPr>`;
    await checkPeers(form, 15, [['Label', 'After']], { pictures: 'cellTop' });
  }
);

test('two editors wrap cell text at the saved paragraph offset', async () => {
  const square = picture(1, true)
    .replace('behindDoc="1"', 'behindDoc="0"')
    .replace('<wp:wrapNone/>', '<wp:wrapSquare wrapText="bothSides"/>')
    .replace('>12700<', '>177800<')
    .replaceAll('cx="254000"', 'cx="3048000"');
  const label = p('Label\nValue').replace('</w:p>', square + '</w:p>');
  const form =
    '<w:tbl><w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid>' +
    `<w:tr><w:tc>${label}</w:tc></w:tr></w:tbl>${p('After')}<w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['Label', 'After']], { pictures: 'cell' });
});

test('both editors keep the cell margin fixed when text precedes an anchored picture', async () => {
  const square = picture(1, true)
    .replace('behindDoc="1"', 'behindDoc="0"')
    .replace('<wp:wrapNone/>', '<wp:wrapSquare wrapText="bothSides"/>')
    .replace('relativeFrom="paragraph"', 'relativeFrom="margin"')
    .replace('>12700<', '>177800<')
    .replaceAll('cx="254000"', 'cx="3048000"');
  const form =
    '<w:tbl><w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid>' +
    `<w:tr><w:tc>${p('Label')}<w:p>${square}</w:p></w:tc></w:tr></w:tbl>${p('After')}<w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['Label', 'After']], { pictures: 'cellMargin' });
});

test('two editors preserve nonbreaking spaces before punctuation in a justified cell', async () => {
  const question =
    '<w:p><w:pPr><w:jc w:val="both"/></w:pPr><w:r><w:rPr><w:lang w:val="fr-FR" w:eastAsia="zh-CN"/></w:rPr><w:t>Budget&#160;?</w:t></w:r></w:p>';
  const form =
    '<w:tbl><w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid>' +
    `<w:tr><w:tc>${question}</w:tc></w:tr></w:tbl>${p('After')}<w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['Budget\u00a0?', 'After']]);
});

test('both editors keep a leading decimal point with its digits after wrapping', async () => {
  const form =
    p('Label') +
    '<w:tbl><w:tblPr><w:tblW w:w="900" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="900"/></w:tblGrid><w:tr><w:tc><w:p>' +
    '<w:r><w:t xml:space="preserve">Code </w:t></w:r><w:r><w:t>.</w:t></w:r>' +
    '<w:r><w:rPr><w:b/></w:rPr><w:t>136</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
    `${p('After')}<w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['Label', 'After']], { decimal: true });
});

test('two editors preserve punctuation across matching runs during edits', async () => {
  const run = (text: string) => `<w:r><w:rPr><w:kern w:val="2"/></w:rPr><w:t>${text}</w:t></w:r>`;
  const label = '<w:p>' + run('COST') + run(', total') + '</w:p>';
  const form =
    '<w:tbl><w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid>' +
    `<w:tr><w:tc>${label}</w:tc></w:tr></w:tbl>${p('After')}<w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['COST', 'After']]);
});

test('a floating table anchored to a section mark leaves no extra line in either editor', async () => {
  const form =
    '<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="text" w:horzAnchor="margin" w:tblpY="100"/><w:tblW w:w="4800" w:type="dxa"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid><w:tr><w:tc>' +
    p('Cell') +
    `</w:tc></w:tr></w:tbl><w:p><w:pPr><w:sectPr>${page}</w:sectPr></w:pPr></w:p>` +
    p('After', 120) +
    `<w:sectPr><w:type w:val="continuous"/>${page}</w:sectPr>`;
  // The 145 pt body fits the offset, the row, and the next line with 6 pt left.
  await checkPeers(form, 15, [['Cell', 'After']]);
});

test('two editors keep a framed heading above a split floating table', async () => {
  const heading = p('Heading', 12).replace(
    '<w:pPr>',
    '<w:pPr><w:framePr w:w="4100" w:wrap="around" w:vAnchor="text" w:hAnchor="page" w:x="650" w:y="200"/>'
  );
  const form =
    p('Lead', 12) +
    heading +
    '<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="text" w:horzAnchor="margin" w:tblpY="601"/><w:tblW w:w="4800" w:type="dxa"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid><w:tr><w:tc>' +
    p('Cell', 12).repeat(14) +
    '</w:tc></w:tr></w:tbl>' +
    p('After', 12) +
    `<w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['Heading'], ['After']]);
});

test('two editors keep selections aligned with an unavailable proportional font', async () => {
  const label = p('Label').replace(
    '<w:r>',
    '<w:r><w:rPr><w:rFonts w:ascii="Unlisted" w:hAnsi="Unlisted"/></w:rPr>'
  );
  const form =
    '<w:tbl><w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid>' +
    `<w:tr><w:tc>${label}</w:tc></w:tr></w:tbl>${p('Value')}<w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['Label', 'Value']], { fontTable: true });
});

test('two editors keep editable text after misplaced run properties', async () => {
  const label = p('Label').replace('<w:r>', '<w:rPr/><w:r>');
  const value = p('Value').replace('<w:r>', '<w:rPr><w:vanish/></w:rPr><w:r>');
  const form =
    '<w:tbl><w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid>' +
    `<w:tr><w:tc>${label}</w:tc></w:tr></w:tbl>${value}<w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['Label', 'Value']]);
});

test('two editors reserve the closing rule even with a saved page break in the row', async () => {
  const rules = ['top', 'bottom', 'insideH']
    .map((edge) => `<w:${edge} w:val="single" w:sz="4"/>`)
    .join('');
  // Two 71.85 pt lines plus three half-point rules exceed the 145 pt body.
  const row = (text: string, saved = false) => {
    const line = p(text, 71.85);
    return (
      '<w:tr><w:tc>' +
      (saved ? line.replace('<w:r>', '<w:r><w:lastRenderedPageBreak/>') : line) +
      '</w:tc></w:tr>'
    );
  };
  const form =
    `<w:tbl><w:tblPr><w:tblBorders>${rules}</w:tblBorders></w:tblPr>` +
    '<w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid>' +
    row('First') +
    row('Middle', true) +
    row('Last') +
    `</w:tbl><w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['First'], ['Middle'], ['Last']]);
});

test('two editors keep text below the widest closing border of a nested table', async () => {
  const cell = (text: string, width: number) =>
    '<w:tc><w:tcPr><w:tcW w:w="1800" w:type="dxa"/><w:tcBorders>' +
    `<w:bottom w:val="single" w:sz="${width}"/></w:tcBorders></w:tcPr>${p(text)}</w:tc>`;
  const inner =
    '<w:tbl><w:tblPr><w:tblW w:w="3600" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="1800"/><w:gridCol w:w="1800"/></w:tblGrid>' +
    '<w:tr><w:trPr><w:trHeight w:hRule="exact" w:val="600"/></w:trPr>' +
    cell('Left', 4) +
    cell('Right', 18) +
    '</w:tr></w:tbl>';
  const form =
    '<w:tbl><w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid><w:tr><w:tc>' +
    p('Before') +
    inner +
    p('After') +
    `</w:tc></w:tr></w:tbl><w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['Before', 'After']], {
    checkTable(table) {
      const blocks = table.rows[0]!.cells[0]!.blocks;
      const nested = blocks[1]!;
      expect(nested.kind).toBe('table');
      expect(nested.box.height).toBeCloseTo(32.25, 5);
      expect(blocks[2]!.box.y).toBeCloseTo(nested.box.y + nested.box.height, 5);
    },
  });
});

test('two editors keep vertical labels and remote selections aligned after reconnection', async () => {
  const cell = (dir: string, label: string) =>
    `<w:tc><w:tcPr><w:textDirection w:val="${dir}"/></w:tcPr>${p(label)}</w:tc>`;
  const form =
    '<w:tbl><w:tblGrid><w:gridCol w:w="800"/><w:gridCol w:w="800"/></w:tblGrid>' +
    '<w:tr><w:trPr><w:trHeight w:val="1800" w:hRule="atLeast"/></w:trPr>' +
    cell('tbRl', 'Down') +
    cell('btLr', 'Upward') +
    `</w:tr></w:tbl><w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['Down', 'Upward']]);
});

test('two editors hyphenate a word across matching runs during edits', async () => {
  const runs = ['Si', 'l', 'bentrennung']
    .map((text) => `<w:r><w:rPr><w:lang w:val="de-DE"/></w:rPr><w:t>${text}</w:t></w:r>`)
    .join('');
  const form =
    '<w:tbl><w:tblPr><w:tblW w:type="dxa" w:w="1300"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="1300"/></w:tblGrid>' +
    `<w:tr><w:tc><w:p>${runs}</w:p></w:tc></w:tr></w:tbl>${p('After')}<w:sectPr>${page}</w:sectPr>`;
  try {
    await installHyphenation({ patterns: PACKAGE_PATTERNS, preload: ['de-DE'] });
    await checkPeers(form, 15, [['Silben', 'After']], { hyphenate: true });
  } finally {
    installHyphenationProvider(null);
  }
});

test('two editors keep balanced spaces beside the page number after edits', async () => {
  const footer =
    `<w:ftr xmlns:w="${W}"><w:p><w:r><w:t xml:space="preserve">Page </w:t></w:r>` +
    '<w:r><w:fldChar w:fldCharType="begin"/><w:instrText> PAGE </w:instrText>' +
    '<w:fldChar w:fldCharType="separate"/><w:t>1</w:t><w:fldChar w:fldCharType="end"/></w:r>' +
    '<w:r><w:t xml:space="preserve"> of 1</w:t></w:r></w:p></w:ftr>';
  await checkPeers(
    p('Start') + `<w:sectPr><w:footerReference w:type="default" r:id="footer"/>${page}</w:sectPr>`,
    14,
    [['Start']],
    { footer, balanced: true }
  );
});

test('both editors recalculate a wrapping page total after deleting lines', async () => {
  const footer =
    `<w:ftr xmlns:w="${W}"><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="280" w:lineRule="exact"/></w:pPr><w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t>${'A'.repeat(39)}</w:t></w:r>` +
    '<w:fldSimple w:instr=" NUMPAGES "><w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t>2</w:t></w:r></w:fldSimple></w:p></w:ftr>';
  const form =
    p('Start') +
    p('Line').repeat(90) +
    '<w:sectPr><w:footerReference w:type="default" r:id="footer"/>' +
    page.replace('<w:pgMar', '<w:pgMar w:footer="300"') +
    '</w:sectPr>';
  await checkPeers(form, 15, [['Start']], { footer });
});

test('two editors keep a reference to a placeholder inside a split instruction', async () => {
  const field =
    '<w:r><w:fldChar w:fldCharType="begin"/><w:instrText>FORM</w:instrText></w:r>' +
    '<w:bookmarkStart w:id="7" w:name="Target"/>' +
    '<w:r><w:instrText>TEXT</w:instrText><w:fldChar w:fldCharType="separate"/></w:r>' +
    '<w:r><w:t>&#8194;</w:t></w:r><w:bookmarkEnd w:id="7"/><w:r><w:fldChar w:fldCharType="end"/></w:r>';
  const form =
    '<w:tbl><w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid><w:tr><w:tc>' +
    p('Label').replace('</w:p>', field + '</w:p>') +
    '</w:tc></w:tr></w:tbl>' +
    p('After').replace('</w:p>', '<w:fldSimple w:instr=" REF Target "/></w:p>') +
    `<w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['Label', 'After']], { reference: true });
});

test('two editors keep a blank field after a tab on the label line', async () => {
  const field =
    '<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val="Box"/><w:textInput/></w:ffData></w:fldChar></w:r>' +
    '<w:r><w:instrText> FORMTEXT </w:instrText><w:fldChar w:fldCharType="separate"/></w:r>' +
    '<w:r><w:t>&#8194;</w:t></w:r>'.repeat(5) +
    '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  const form =
    p('First') +
    '<w:tbl><w:tblPr><w:tblW w:w="4800" w:type="dxa"/><w:tblLayout w:type="fixed"/>' +
    '<w:tblCellMar><w:left w:type="dxa" w:w="0"/><w:right w:type="dxa" w:w="0"/></w:tblCellMar>' +
    '</w:tblPr><w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid><w:tr><w:tc>' +
    '<w:p><w:pPr><w:tabs><w:tab w:val="right" w:pos="4800"/></w:tabs></w:pPr>' +
    '<w:r><w:tab/><w:t xml:space="preserve">Title </w:t></w:r>' +
    field +
    '</w:p></w:tc></w:tr></w:tbl>' +
    p('After') +
    `<w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['First', 'Title ', 'After']], {
    measurer: {
      ...createFixedMeasurer(6, 12),
      measure: (text) => text.length * 6 + (text.match(/0/g)?.length ?? 0) * 2,
    },
    checkTable(table) {
      const block = table.rows[0]!.cells[0]!.blocks[0]!;
      if (block.kind !== 'paragraph') throw Error('Expected a paragraph');
      expect(block.lines).toHaveLength(1);
      const last = block.lines[0]!.spans.at(-1)!;
      expect(last.box.x + last.box.width).toBeCloseTo(table.box.x + 240, 5);
    },
  });
});

test('two editors keep a picture rule centered after edits and reopen', async () => {
  const rule =
    `<w:p><w:r><w:pict xmlns:v="${VML}" xmlns:o="${OFFICE}" xmlns:r="${R}">` +
    '<v:shape type="#_x0000_t75" o:hr="t" o:hralign="center" style="width:100pt;height:8pt">' +
    '<v:imagedata r:id="pic"/></v:shape></w:pict></w:r></w:p>';
  await checkPeers(
    p('Label') + rule + p('After') + `<w:sectPr>${page}</w:sectPr>`,
    14,
    [['Label', 'After']],
    { pictures: 'rule' }
  );
});

for (const anchor of ['page', 'text'])
  test(`two editors keep text between a picture and a table anchored to ${anchor}`, async () => {
    const square = picture(1, true)
      .replace('behindDoc="1"', 'behindDoc="0"')
      .replace('<wp:wrapNone/>', '<wp:wrapSquare wrapText="bothSides"/>');
    const form =
      p('Label').replace(
        '<w:r>',
        (anchor === 'text'
          ? square.replace('relativeFrom="paragraph"', 'relativeFrom="margin"')
          : square) + '<w:r>'
      ) +
      `<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="${anchor}" w:horzAnchor="margin" w:tblpY="${anchor === 'text' ? 1 : 601}" w:tblpXSpec="right"/>` +
      '<w:tblW w:w="1200" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="1200"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="1400" w:hRule="exact"/></w:trPr>' +
      `<w:tc>${p('Cell')}</w:tc></w:tr></w:tbl>` +
      p('After') +
      `<w:sectPr>${page}</w:sectPr>`;
    await checkPeers(form, 15, [['Label', 'After']], { pictures: 'beside' });
  });

test('two editors toggle a checkbox with a trailing blank marker and edit its label', async () => {
  const field =
    '<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val="Choice"/><w:enabled/>' +
    '<w:checkBox><w:sizeAuto/></w:checkBox></w:ffData></w:fldChar></w:r>' +
    '<w:r><w:instrText> FORMCHECKBOX __</w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  const form =
    '<w:tbl><w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid><w:tr><w:tc>' +
    p('Label').replace('<w:r>', field + '<w:r>') +
    `</w:tc></w:tr></w:tbl><w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['Label']], { checkbox: true });
});

async function checkFootnote(note: string, hyphenate = false) {
  const row = (content: string) => `<w:tr><w:tc>${content}</w:tc></w:tr>`;
  const reference = '<w:r><w:footnoteReference w:id="1"/></w:r>';
  const form =
    p('Before', 112) +
    '<w:tbl><w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid>' +
    row(p('First')) +
    row(p('Cited').replace('</w:p>', reference + '</w:p>') + p('Detail') + p('Last')) +
    `</w:tbl>${p('After')}<w:sectPr>${page}</w:sectPr>`;
  const footnotes =
    `<w:footnotes xmlns:w="${W}">` +
    `<w:footnote w:type="separator" w:id="-1">${p('').replace('<w:t></w:t>', '<w:separator/>')}</w:footnote>` +
    `<w:footnote w:id="1">${note}</w:footnote></w:footnotes>`;
  await checkPeers(form, 15, [['First'], ['Cited', 'Last']], { footnotes, hyphenate });
}

test('both editors move a short split row with its footnote', async () => {
  await checkFootnote(p('Line one\nLine two'));
});

test('both editors refresh a footnote after its patterns load', async () => {
  const note = p('Die Bundesverfassungsgerichtsentscheidung und die Donaudampfschifffahrt').replace(
    '<w:r>',
    '<w:r><w:rPr><w:lang w:val="de-DE"/></w:rPr>'
  );
  try {
    await installHyphenation({ patterns: PACKAGE_PATTERNS });
    await checkFootnote(note, true);
  } finally {
    installHyphenationProvider(null);
  }
});

test('both editors place the last word and the clipped spaces at the same margin', async () => {
  const form =
    '<w:tbl><w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid><w:tr><w:tc>' +
    '<w:p><w:pPr><w:jc w:val="both"/></w:pPr><w:r><w:t xml:space="preserve">' +
    `Project name${' '.repeat(80)}Next` +
    `</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 14, [['Next']], { clippedSpaces: true });
});

test('both editors keep a dotted border outside the last character', async () => {
  const form =
    p('Label') +
    '<w:tbl><w:tblPr><w:tblW w:w="1460" w:type="dxa"/><w:tblLayout w:type="fixed"/>' +
    '<w:tblBorders><w:left w:val="dotted" w:sz="8"/><w:right w:val="dotted" w:sz="8"/></w:tblBorders>' +
    '<w:tblCellMar><w:left w:type="dxa" w:w="0"/><w:right w:type="dxa" w:w="0"/></w:tblCellMar></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="1460"/></w:tblGrid><w:tr><w:tc>' +
    p('First name') +
    `</w:tc></w:tr></w:tbl>${p('After')}<w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['Label', 'After']], { dotted: true });
});

test('two editors keep fitted columns and partial borders through edits and reopen', async () => {
  const cell = (label: string, width: number, properties = '') =>
    `<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="${width}"/>${properties}</w:tcPr>${p(label)}</w:tc>`;
  const automatic =
    '<w:tbl><w:tblPr><w:tblW w:type="auto" w:w="0"/><w:tblInd w:type="dxa" w:w="240"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="2600"/><w:gridCol w:w="1960"/></w:tblGrid>' +
    `<w:tr>${cell('First', 2400)}${cell('Second', 2400)}</w:tr></w:tbl>`;
  const fixed =
    '<w:tbl><w:tblPr><w:tblW w:type="dxa" w:w="4200"/><w:tblLayout w:type="fixed"/>' +
    '<w:tblBorders><w:left w:val="single" w:sz="8"/><w:right w:val="single" w:sz="8"/></w:tblBorders></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="1400"/><w:gridCol w:w="1400"/><w:gridCol w:w="1400"/></w:tblGrid>' +
    `<w:tr>${cell('Heading', 4800, '<w:gridSpan w:val="3"/>')}</w:tr>` +
    `<w:tr>${cell('Left', 1200, '<w:tcBorders><w:left w:val="nil"/></w:tcBorders>')}` +
    `${cell('Value', 3600, '<w:gridSpan w:val="2"/>')}</w:tr>` +
    `<w:tr>${cell('Name', 3200, '<w:gridSpan w:val="2"/>')}${cell('Right', 1600)}</w:tr></w:tbl>`;
  const body = automatic + p('') + fixed + `<w:sectPr>${page}</w:sectPr>`;
  await checkPeers(body, 15, [['Second', 'Value', 'Right']]);
});

test('both editors keep the leading line break below a wide floating table', async () => {
  const form =
    p('Lead') +
    '<w:tbl><w:tblPr><w:tblpPr w:leftFromText="180" w:rightFromText="180" w:vertAnchor="text" ' +
    'w:horzAnchor="margin" w:tblpX="-90" w:tblpY="86"/><w:tblW w:w="4700" w:type="dxa"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="4700"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="1840" w:hRule="exact"/></w:trPr>' +
    `<w:tc>${p('Cell')}</w:tc></w:tr></w:tbl>` +
    p('\n').replace('<w:br/>', '<w:br w:type="textWrapping" w:clear="all"/>') +
    p('Next') +
    `<w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['Lead', 'Cell'], ['Next']]);
});

test.each([true, false])(
  'both editors keep the baseline for repeated symbols (face has glyph %s)',
  async (covers) => {
    const face = resolveMetricFixture(autoSpacingSfntFixture(128, 256, 2, 0, 1 << 17));
    const base = createFixedMeasurer(6, 12);
    const row = (label: string) =>
      '<w:tr><w:tc><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>' +
      '<w:r><w:rPr><w:rFonts w:hint="eastAsia" w:eastAsia="Metric Face"/></w:rPr><w:t>☐</w:t></w:r>' +
      `<w:r><w:t>${label}</w:t></w:r></w:p></w:tc></w:tr>`;
    const form =
      '<w:tbl><w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid>' +
      row('First') +
      row('Second') +
      row('Third') +
      `</w:tbl><w:sectPr>${page}</w:sectPr>`;
    await checkPeers(form, 15, [['First', 'Third']], {
      measurer: {
        ...base,
        faceCovers: (text, style) => covers || text !== '☐' || style.fontFamily !== 'Metric Face',
        lineMetrics(style, text) {
          if (style.fontFamily !== 'Metric Face') return base.lineMetrics(style, text);
          return cjkLineMetrics(face, 12, { height: 12, baseline: (12 * 220) / 256 }, 0, 0, true);
        },
      },
      checkTable(table) {
        const label = table.rows[2]!.cells[0]!.blocks[0]!;
        if (label.kind !== 'paragraph') throw new Error('Missing third row');
        const line = label.lines[0]!;
        expect(line.box.y + line.baseline).toBeCloseTo((12 * (332 * 2 + 258)) / 256, 3);
      },
    });
  }
);

test('both editors keep the owners of an indented style separator on one line', async () => {
  const lead = p('Lead').replace(
    '</w:pPr>',
    '<w:ind w:left="420"/><w:rPr><w:vanish/><w:specVanish/></w:rPr></w:pPr>'
  );
  const tail = p('Tail').replace(
    '</w:pPr>',
    '<w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/><w:adjustRightInd w:val="0"/></w:pPr>'
  );
  const form =
    '<w:tbl><w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid><w:tr><w:tc>' +
    p('Base', 121) +
    '</w:tc></w:tr></w:tbl>' +
    lead +
    tail +
    `<w:sectPr>${page}</w:sectPr>`;
  await checkPeers(form, 15, [['Lead', 'Tail']]);
});

test('a linked default style keeps page breaks and selections aligned on both peers', async () => {
  const styles =
    `<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:default="1" w:styleId="Base">` +
    '<w:name w:val="Normal"/><w:pPr><w:spacing w:after="0" w:line="240"/></w:pPr></w:style></w:styles>';
  const body =
    '<w:tbl><w:tblGrid><w:gridCol w:w="3200"/></w:tblGrid>' +
    `<w:tr><w:tc>${p('Lead')}</w:tc></w:tr></w:tbl>` +
    ['Line', 'More', 'Tail'].map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('') +
    `<w:sectPr>${page.replace('4100', '2420')}</w:sectPr>`;
  await checkPeers(body, 15, [['Lead'], ['Tail']], {
    styles,
    settings: '<w:linkStyles/>',
    measurer: createFixedMeasurer(6, 12),
  });
});
