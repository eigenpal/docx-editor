/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { COMPAT_SETTING_URI } from '../../../../core/src/layout/compatibility/compatibility-profile.ts';
import { OFFICE, VML, WORD_VML } from '../../../../core/src/store/package/legacy-vml-values.ts';
import { FORMAT_DEFAULT_LATIN_FAMILY } from '../../../../core/src/store/package/default-font-faces.ts';
import { expect, test } from 'bun:test';
import { unzipSync, zipSync } from 'fflate';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { installHyphenation } from '../../hyphenation/index.ts';
import { PACKAGE_PATTERNS } from '../../hyphenation/__tests__/package-patterns.ts';
import {
  caretAt,
  installHyphenationProvider,
  type TableFragmentRecord,
} from '@docx-editor.dev/core/layout';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, W, REL, R } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

const page =
  '<w:pgSz w:w="6000" w:h="4100"/><w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/>';
const p = (text: string, height = 14) =>
  `<w:p><w:pPr><w:spacing w:after="0" w:before="0" w:line="${height * 20}" w:lineRule="exact"/></w:pPr><w:r><w:t>${text.replaceAll('\n', '</w:t><w:br/><w:t>')}</w:t></w:r></w:p>`;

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

test.each([false, true])(
  'two editors keep overlapping merges across a page break (borders %p)',
  async (bordered) => {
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
      const first = i === 0 ? head('Outer', 6) : next;
      const second = i === 2 ? head('Inner', 4) : i > 2 && i < 6 ? next : cell(p('Cell' + i));
      return (
        '<w:tr><w:trPr><w:cantSplit/><w:trHeight w:val="480"/></w:trPr>' +
        first +
        second +
        cell(p('Row' + i)) +
        '</w:tr>'
      );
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

test('both editors move a short split row with its footnote', async () => {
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
    `<w:footnote w:id="1">${p('Line one\nLine two')}</w:footnote></w:footnotes>`;
  await checkPeers(form, 15, [['First'], ['Cited', 'Last']], { footnotes });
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

interface FormOptions {
  checkTable?: (table: TableFragmentRecord) => void;
  centered?: boolean;
  clippedSpaces?: boolean;
  dotted?: boolean;
  decimal?: boolean;
  checkbox?: boolean;
  pictures?:
    'edge' | 'frame' | 'square' | 'cell' | 'cellMargin' | 'above' | 'cellTop' | 'rule' | 'beside';
  fontTable?: boolean;
  hyphenate?: boolean;
  footer?: string;
  footnotes?: string;
  balanced?: boolean;
  reference?: boolean;
}

async function checkPeers(
  body: string,
  mode: number,
  labels: string[][],
  {
    pictures,
    fontTable,
    hyphenate,
    footer,
    footnotes,
    balanced,
    reference,
    checkbox,
    checkTable,
    centered,
    clippedSpaces,
    dotted,
    decimal,
  }: FormOptions = {}
) {
  const harness = createPeerHarness('form-pagination-' + mode, { offlineEditing: true });
  const parts = ['settings'];
  if (pictures || fontTable) parts.push('styles');
  if (fontTable) parts.push('fontTable');
  if (footer) parts.push('footer');
  if (footnotes) parts.push('footnotes');
  const source = zipDocument(body, {
    overrides:
      parts
        .map(
          (name) =>
            `<Override PartName="/word/${name}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${name}+xml"/>`
        )
        .join('') + (pictures ? '<Default Extension="png" ContentType="image/png"/>' : ''),
    documentRels:
      `<Relationships xmlns="${REL}">` +
      parts
        .map((name) => `<Relationship Id="${name}" Type="${R}/${name}" Target="${name}.xml"/>`)
        .join('') +
      (pictures ? `<Relationship Id="pic" Type="${R}/image" Target="media/image.png"/>` : '') +
      '</Relationships>',
    extraXml: {
      ...(footer ? { 'word/footer.xml': footer } : {}),
      ...(footnotes ? { 'word/footnotes.xml': footnotes } : {}),
      ...(fontTable
        ? {
            'word/styles.xml': `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Document Face" w:hAnsi="Document Face"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`,
            'word/fontTable.xml': `<w:fonts xmlns:w="${W}"><w:font w:name="Unlisted"><w:family w:val="modern"/><w:pitch w:val="variable"/></w:font></w:fonts>`,
          }
        : {}),
      ...(pictures
        ? {
            'word/styles.xml': `<w:styles xmlns:w="${W}"><w:style w:type="character" w:styleId="Hide"><w:rPr><w:vanish/></w:rPr></w:style></w:styles>`,
          }
        : {}),
      'word/settings.xml': `<w:settings xmlns:w="${W}">${hyphenate ? '<w:autoHyphenation/>' : ''}<w:compat>${balanced ? '<w:balanceSingleByteDoubleByteWidth/>' : ''}${mode === 11 ? '<w:splitPgBreakAndParaMark/>' : ''}<w:compatSetting w:name="compatibilityMode" w:uri="${COMPAT_SETTING_URI}" w:val="${mode}"/></w:compat></w:settings>`,
    },
  });
  const peers = await harness.pair(
    pictures
      ? zipSync({
          ...unzipSync(source),
          'word/media/image.png': Uint8Array.from(
            atob(
              'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII='
            ),
            (c) => c.charCodeAt(0)
          ),
        })
      : source
  );
  const hosts = [document.createElement('div'), document.createElement('div')];
  const editors = [peers.alice, peers.bob].map((peer, index) => {
    peer.detach();
    return createDocxEditor({
      fonts: [],
      container: hosts[index]!,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
  });
  type Editor = ReturnType<typeof createDocxEditor>;
  const [alice, bob] = editors as [Editor, Editor];
  const sync = () => {
    for (const peer of [peers.alice, peers.bob]) peer.room.session.flushPendingJournals();
  };
  type Page = ReturnType<NonNullable<Editor['surface']>['layout']>['pages'][number];
  const blocks = (page: Page) =>
    page.fragments.flatMap((f) =>
      f.kind === 'table'
        ? [f, ...f.rows.flatMap((row) => row.cells.flatMap((cell) => cell.blocks))]
        : [f]
    );
  const geometry = (editor: Editor) =>
    editor
      .surface!.layout()
      .pages.map((page) => [
        page.contentBox,
        page.footnotes?.notes.map((note) => [note.noteId, note.fragments.map((f) => f.box)]),
        page.footer?.fragments.map((f) =>
          f.kind === 'paragraph' ? f.lines.map((l) => l.spans.map((s) => [s.text, s.box])) : f.box
        ),
        page.anchoredDrawings?.map((d) => [d.x, d.y]),
        blocks(page).map((fragment) =>
          fragment.kind === 'paragraph'
            ? fragment.lines.map((line) => [
                line.box,
                line.baseline,
                line.drawings?.map((d) => [d.x, d.y]),
                line.spans.map((span) => span.text).join(''),
              ])
            : fragment.box
        ),
      ]);
  const converge = async () => {
    sync();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(left)).toBe(packageFingerprint(right));
    expect(saveReopenDigest(left)).toEqual(saveReopenDigest(right));
    expect(geometry(alice)).toEqual(geometry(bob));
    const cold = createDocxEditor({
      fonts: [],
      container: document.createElement('div'),
      document: await alice.save(),
    });
    try {
      expect(geometry(cold)).toEqual(geometry(alice));
      if (checkTable) {
        for (const editor of [alice, bob, cold]) {
          const table = editor
            .surface!.layout()
            .pages[0]!.fragments.find((f) => f.kind === 'table');
          if (!table) throw new Error('Missing first-page table');
          checkTable(table);
        }
      }
    } finally {
      cold.destroy();
    }
  };
  try {
    await converge();
    if (checkbox) {
      const box = (host: HTMLElement) => host.querySelector('[data-docx-form-checkbox]');
      const checked = () => hosts.map((host) => box(host)?.getAttribute('aria-checked'));
      expect(checked()).toEqual(['false', 'false']);
      box(hosts[0]!)!.dispatchEvent(
        new PointerEvent('pointerdown', {
          button: 0,
          pointerId: 1,
          pointerType: 'mouse',
          bubbles: true,
          cancelable: true,
        })
      );
      await converge();
      expect(checked()).toEqual(['true', 'true']);
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      await converge();
      expect(checked()).toEqual(['false', 'false']);
      expect(alice.exec({ type: 'redo' }).ok).toBe(true);
      await converge();
      expect(checked()).toEqual(['true', 'true']);
    }
    let pages = alice.surface!.layout().pages;
    if (balanced) {
      const first = pages[0]!.footer?.fragments[0];
      if (first?.kind !== 'paragraph') throw Error('Missing footer');
      const spans = first.lines[0]!.spans;
      expect(spans.map((span) => span.text).join('')).toBe('Page 1 of 1');
      expect(
        spans.filter((span) => span.text === ' ' && span.style.characterSpacingPt !== 0)
      ).toHaveLength(2);
    } else if (footer) {
      // A 240 pt line holds the 39 letters and one digit. With two digits
      // the footer takes a second line, leaving space for nine body lines.
      expect(pages).toHaveLength(11);
      expect(pages[0]!.contentBox.height).toBe(132);
      const paragraphs = pages[0]!.fragments.filter((f) => f.kind === 'paragraph');
      alice.surface!.setSelection({
        anchor: { paragraphId: paragraphs[1]!.paragraphId, offset: 0 },
        head: { paragraphId: paragraphs[6]!.paragraphId, offset: 0 },
      });
      expect(alice.exec({ type: 'deleteText' }).ok).toBe(true);
      await converge();
      expect(alice.surface!.layout().pages).toHaveLength(9);
      expect(alice.surface!.layout().pages[0]!.contentBox.height).toBe(145);
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      await converge();
      expect(alice.surface!.layout().pages).toHaveLength(pages.length);
      expect(alice.exec({ type: 'redo' }).ok).toBe(true);
      await converge();
      pages = alice.surface!.layout().pages;
      expect(pages).toHaveLength(9);
    } else expect(pages).toHaveLength(labels.length);
    if (reference) {
      const last = pages[0]!.fragments.at(-1)!;
      expect(
        last.kind === 'paragraph' && last.lines.flatMap((l) => l.spans.map((s) => s.text)).join('')
      ).toBe('After ');
    }
    if (footnotes) {
      expect(pages).toHaveLength(2);
      expect(pages[0]!.footnotes?.notes ?? []).toHaveLength(0);
      expect(pages[1]!.footnotes?.notes.map((note) => note.noteId)).toEqual([1]);
      const table = pages[1]!.fragments.find((f) => f.kind === 'table')!;
      expect(table.rows[0]!.isContinuation).not.toBe(true);
    }
    if (clippedSpaces) {
      const table = pages[0]!.fragments.find((f) => f.kind === 'table')!;
      const field = table.rows[0]!.cells[0]!.blocks[0]!;
      if (field.kind !== 'paragraph') throw new Error('Missing label');
      const first = field.lines[0]!;
      const edge = first.box.x + first.box.width;
      const word = first.spans.find((span) => span.text.trim() === 'name')!;
      for (const span of first.spans.slice(first.spans.indexOf(word) + 1)) {
        expect(span.box.x).toBeCloseTo(edge, 2);
        expect(span.box.width).toBe(0);
      }
    }
    if (dotted) {
      const table = pages[0]!.fragments.find((f) => f.kind === 'table')!;
      const cell = table.rows[0]!.cells[0]!;
      const field = cell.blocks[0]!;
      if (field.kind !== 'paragraph') throw new Error('Missing label');
      expect(field.lines[0]!.box.x - cell.box.x).toBe(0.5);
      expect(field.lines[0]!.box.width).toBe(72);
      expect(field.lines).toHaveLength(1);
    }
    if (decimal) {
      const table = pages[0]!.fragments.find((f) => f.kind === 'table')!;
      const field = table.rows[0]!.cells[0]!.blocks[0]!;
      if (field.kind !== 'paragraph') throw new Error('Missing number');
      expect(
        field.lines.map((l) =>
          l.spans
            .map((s) => s.text)
            .join('')
            .trim()
        )
      ).toEqual(['Code', '.136']);
    }
    if (pictures === 'edge') {
      const [, picture, after] = pages[0]!.fragments.filter((f) => f.kind === 'paragraph');
      expect(picture!.lines).toHaveLength(2);
      expect(picture!.lines[0]!.drawings).toHaveLength(1);
      expect(picture!.lines[1]!.spans.map((span) => span.text).join('')).toBe('\t\t');
      expect(after!.box.y).toBeCloseTo(picture!.box.y + picture!.box.height, 2);
    } else if (pictures === 'above') {
      const table = pages[0]!.fragments.find((f) => f.kind === 'table')!;
      const [, mark, after] = pages[0]!.fragments.filter((f) => f.kind === 'paragraph');
      expect(pages[0]!.anchoredDrawings![0]!.y).toBeCloseTo(15, 2);
      expect(mark!.lines[0]!.box.y).toBeCloseTo(table.box.y + table.box.height + 3, 2);
      expect(after!.box.y).toBeCloseTo(mark!.box.y + mark!.box.height, 2);
    } else if (pictures === 'beside') {
      const table = pages[0]!.fragments.find((f) => f.kind === 'table');
      const after = pages[0]!.fragments.find(
        (f) =>
          f.kind === 'paragraph' && f.lines.some((l) => l.spans.some((s) => s.text === 'After'))
      );
      if (!table || after?.kind !== 'paragraph') throw new Error('Missing block');
      expect(after.box.y).toBeLessThan(table.box.y + table.box.height);
      expect(pages[0]!.anchoredDrawings).toHaveLength(1);
    } else if (pictures === 'rule') {
      const images = pages[0]!.fragments.flatMap((f) =>
        f.kind === 'paragraph' ? f.lines.flatMap((l) => l.drawings ?? []) : []
      );
      expect(images).toHaveLength(1);
      expect(images[0]!.x).toBeCloseTo((pages[0]!.contentBox.width - 100) / 2, 2);
    } else if (pictures === 'cellTop') {
      const paragraphs = blocks(pages[0]!).flatMap((f) => (f.kind === 'paragraph' ? f.lines : []));
      const span = (label: string) =>
        paragraphs.flatMap((line) => line.spans).find((s) => s.text === label)!;
      expect(span('Label').box.x).toBeGreaterThanOrEqual(22);
      expect(span('After').box.y).toBeGreaterThanOrEqual(60);
    } else if (pictures === 'cell' || pictures === 'cellMargin') {
      if (pictures === 'cellMargin') {
        const after = pages[0]!.fragments.find((f) => f.kind === 'paragraph');
        expect(after?.box.y).toBeGreaterThan(34);
      }
      expect(pages[0]!.anchoredDrawings).toHaveLength(1);
      expect(pages[0]!.anchoredDrawings![0]!.y).toBeCloseTo(14, 2);
    } else if (pictures) {
      expect(pages[0]!.anchoredDrawings).toHaveLength(2);
      if (pictures === 'square')
        expect(pages[0]!.anchoredDrawings!.map((d) => d.x).sort((a, b) => a - b)).toEqual([2, 24]);
      else
        expect(
          pages[0]!.fragments.some(
            (f) => f.kind === 'paragraph' && f.lines.some((l) => l.drawings?.length)
          )
        ).toBe(true);
    } else if (centered) {
      const table = pages[0]!.fragments.find((f) => f.kind === 'table');
      expect(table?.box.y).toBeCloseTo((145 - 20) / 2);
    } else if (!footer) expect(pages[0]!.fragments.some((f) => f.kind === 'table')).toBe(true);
    if (hyphenate) {
      expect(
        blocks(pages[0]!).some(
          (f) =>
            f.kind === 'paragraph' && f.lines.some((line) => line.spans.at(-1)?.optionalHyphenBreak)
        )
      ).toBe(true);
    }
    for (const [index, names] of labels.entries())
      for (const text of names) {
        const fragment = blocks(pages[index]!).find(
          (f) => f.kind === 'paragraph' && f.lines.some((l) => l.spans.some((s) => s.text === text))
        );
        if (fragment?.kind !== 'paragraph') throw Error('Missing ' + text);
        const paragraphId = fragment.paragraphId;
        const select = (editor: Editor, offset: number, end = offset) =>
          editor.surface!.setSelection({
            anchor: { paragraphId, offset },
            head: { paragraphId, offset: end },
          });
        select(alice, 1, 3);
        applyAwarenessUpdate(
          peers.bob.awareness,
          encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
          'test'
        );
        const remote = peers.bob.room.session.remoteSelections()[0]!;
        for (const side of ['anchor', 'head'] as const) {
          const local = caretAt(alice.surface!.layout(), alice.surface!.state().selection[side]);
          expect(local).toBeTruthy();
          expect(
            caretAt(bob.surface!.layout(), {
              paragraphId: remote[side].nodeId,
              offset: remote[side].offset,
            })
          ).toEqual(local);
        }
        peers.pause();
        select(bob, 2);
        expect(alice.exec({ type: 'deleteText' }).ok).toBe(true);
        expect(bob.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
        sync();
        peers.resume();
        await converge();
        expect(alice.exec({ type: 'undo' }).ok).toBe(true);
        await converge();
        expect(alice.exec({ type: 'redo' }).ok).toBe(true);
        await converge();
      }
  } finally {
    editors.forEach((e) => e.destroy());
    harness.cleanup();
  }
}
