// A floating table (`w:tblpPr`, CT_TblPPr, ECMA-376 Part 1, 17.4.57) opens its section for every
// `w:vertAnchor` (ST_VAnchor, 17.18.100). The paragraph after it can still start at the page top.
// There it drops its authored space before (`w:spacing`, CT_Spacing, 17.3.1.33), as below a page
// break. When the table leaves no room for the first line at the top, the line moves below the
// table and keeps that space. Without a leading table, the first paragraph keeps its space before.

import { expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const MARGIN = 72;

const p = (text: string, { before = 0, after = 0, extra = '' } = {}) =>
  `<w:p><w:pPr>${extra}<w:spacing w:before="${before}" w:after="${after}" w:line="240" ` +
  `w:lineRule="auto"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;

interface TableOptions {
  readonly anchor?: 'page' | 'margin' | 'text';
  readonly y?: number;
  readonly width?: number;
  readonly frame?: string;
}

/** A 177pt table, as wide as the text area by default. */
const table = ({ anchor = 'page', y = 3046, width = 9350, frame }: TableOptions = {}) =>
  '<w:tbl><w:tblPr>' +
  (frame === undefined
    ? `<w:tblpPr w:leftFromText="180" w:rightFromText="180" w:vertAnchor="${anchor}" ` +
      `w:horzAnchor="margin" w:tblpX="0" w:tblpY="${y}"/>`
    : '') +
  `<w:tblW w:w="${width}" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>` +
  `<w:tblGrid><w:gridCol w:w="${width}"/></w:tblGrid>` +
  '<w:tr><w:trPr><w:trHeight w:hRule="exact" w:val="3540"/></w:trPr>' +
  `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${p('Cell', { extra: frame })}` +
  '</w:tc></w:tr></w:tbl>';

/** Four lines, the last with space after, then an empty paragraph and one more. */
const text = (before: number) =>
  p('X0', { before }) + p('X1') + p('X2') + p('X3', { after: 120 }) + p('') + p('Tail');

/** The top of every body line on the first page, from the page top. */
function tops(body: string, compatibilityMode: number): Record<string, number> {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>` +
      '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>' +
      '</w:body></w:document>',
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  const layout = layoutSemanticDocument(read.part, 0, {
    measurer: createFixedMeasurer(6, 12),
    compatibilityMode,
  });
  const result: Record<string, number> = {};
  for (const fragment of layout.pages[0]!.fragments)
    if (fragment.kind === 'paragraph')
      for (const line of fragment.lines)
        result[line.spans.map((span) => span.text).join('')] = MARGIN + line.box.y;
  return result;
}

for (const mode of [14, 15]) {
  test(`mode ${mode}: the paragraph after a leading table drops its space before`, () => {
    const tables: TableOptions[] = [
      {},
      { y: 1800 },
      { y: 4200 },
      { width: 4560 },
      { anchor: 'margin', y: 1606 },
      { anchor: 'text', y: 1606 },
    ];
    for (const options of tables)
      for (const before of [0, 120, 360, 720]) {
        const placed = tops(table(options) + text(before), mode);
        expect(placed.X0).toBeCloseTo(MARGIN, 1);
      }
  });

  test(`mode ${mode}: a narrow table at the page top does not keep the space before`, () => {
    const narrow = table({ y: 1440, width: 4560 });
    expect(tops(narrow + text(360), mode).X0).toBeCloseTo(MARGIN, 1);
  });

  test(`mode ${mode}: a line below a table that fills the top keeps its space before`, () => {
    // The table covers 72pt to 249pt.
    const placed = tops(table({ y: 1440 }) + text(360), mode);
    expect(placed.X0).toBeCloseTo(249 + 18, 0);
  });

  test(`mode ${mode}: the first paragraph without a leading table keeps its space before`, () => {
    expect(tops(text(360), mode).X0).toBeCloseTo(MARGIN + 18, 5);
    // A table after the first paragraph changes nothing for that paragraph.
    expect(tops(p('Lead', { before: 360 }) + table() + text(0), mode).Lead).toBeCloseTo(90, 5);
  });

  test(`mode ${mode}: a paragraph before the table keeps both gaps`, () => {
    // The 18pt before collapses with the 6pt after, as without a table.
    for (const after of [0, 120]) {
      const lead = p('Lead', { after });
      const plain = tops(lead + text(360), mode);
      expect(plain.X0! - plain.Lead!).toBeGreaterThan(18);
      expect(tops(lead + table() + text(360), mode).X0).toBeCloseTo(plain.X0!, 5);
    }
  });

  test(`mode ${mode}: a table positioned by a text frame keeps the space before`, () => {
    // CT_FramePr, 17.3.1.11.
    const frame =
      '<w:framePr w:w="9350" w:wrap="around" w:vAnchor="page" w:hAnchor="margin" w:x="0" w:y="3046"/>';
    expect(tops(table({ frame }) + text(360), mode).X0).toBeCloseTo(MARGIN + 18, 5);
  });
}
