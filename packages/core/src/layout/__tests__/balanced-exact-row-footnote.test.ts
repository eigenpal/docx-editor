// Balanced columns (w:cols, CT_Columns, ECMA-376 Part 1 §17.6.4) hold an exact-height row
// (w:trHeight, CT_Height, §17.4.80) on a page that also gets a footnote.
//
// Layout runs once without the note and again with the room it takes. The second run tries the
// column height of the first one. That height can refuse the row, so the search must start again.

import { expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { readOoxmlPackage } from '../../store/package/ooxml-package.ts';
import { resolveNotesPart } from '../../store/package/note-references.ts';
import {
  resolveEndnoteProperties,
  resolveFootnoteProperties,
} from '../../store/package/note-properties.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../index.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const measurer = createFixedMeasurer(6, 14);

const p = (runs: string, pPr = '') =>
  '<w:p><w:pPr><w:widowControl w:val="0"/>' +
  `<w:spacing w:before="0" w:after="0" w:line="280" w:lineRule="exact"/>${pPr}</w:pPr>${runs}</w:p>`;
const text = (value: string) => `<w:r><w:t>${value}</w:t></w:r>`;
const lines = (count: number) => p(text('a')).repeat(count);
/** A page of 170pt with `columns` columns. */
const section = (columns: number) =>
  '<w:sectPr><w:type w:val="continuous"/><w:pgSz w:w="7000" w:h="4200"/>' +
  '<w:pgMar w:top="400" w:bottom="400" w:left="400" w:right="400" w:header="0" w:footer="0"/>' +
  `<w:cols w:num="${columns}" w:space="200"/></w:sectPr>`;
const BORDERS = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
  .map((edge) => `<w:${edge} w:val="single" w:sz="8"/>`)
  .join('');

/** Rows of `heights` (twips, exact) in three balanced columns, then a line with a footnote. */
function layout(heights: readonly number[], compatibilityMode: number) {
  const rows = heights.map(
    (height) =>
      `<w:tr><w:trPr><w:trHeight w:val="${height}" w:hRule="exact"/></w:trPr>` +
      `<w:tc><w:tcPr><w:tcW w:w="1200" w:type="dxa"/></w:tcPr>${p(text('r'))}</w:tc></w:tr>`
  );
  const body =
    lines(2) +
    p(text('a'), section(1)) +
    `<w:tbl><w:tblPr><w:tblW w:w="1200" w:type="dxa"/><w:tblBorders>${BORDERS}</w:tblBorders>` +
    `<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="1200"/></w:tblGrid>${rows.join('')}</w:tbl>` +
    p(text('b') + '<w:r><w:footnoteReference w:id="1"/></w:r>') +
    lines(3) +
    p(text('a'), section(3)) +
    lines(2) +
    section(1);
  const note = (id: number, type: string, content: string) =>
    `<w:footnote${type ? ` w:type="${type}"` : ''} w:id="${id}">${content}</w:footnote>`;
  const entries = {
    '[Content_Types].xml':
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/></Types>',
    '_rels/.rels': `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `<Relationships xmlns="${REL}"><Relationship Id="rIdFn" Type="${R}/footnotes" Target="footnotes.xml"/></Relationships>`,
    'word/document.xml': `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`,
    'word/footnotes.xml':
      `<w:footnotes xmlns:w="${W}">` +
      note(-1, 'separator', p('<w:r><w:separator/></w:r>')) +
      note(0, 'continuationSeparator', p('<w:r><w:continuationSeparator/></w:r>')) +
      note(1, '', lines(4)) +
      '</w:footnotes>',
  };
  const loaded = readOoxmlPackage(
    zipSync(Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, strToU8(v)])))
  );
  if (!loaded.ok) throw Error(loaded.reason);
  const footnotes = resolveFootnoteProperties(undefined, undefined);
  const endnotes = resolveEndnoteProperties(undefined, undefined);
  return layoutSemanticDocument(loaded.package.parts.get(loaded.package.mainDocumentPart)!, 0, {
    measurer,
    compatibilityMode,
    notes: {
      footnotesPart: resolveNotesPart(loaded.package, 'footnote'),
      endnotesPart: null,
      documentFootnoteProps: footnotes,
      footnotePropsBySection: [footnotes, footnotes, footnotes],
      documentEndnoteProps: endnotes,
      endnotePropsBySection: [endnotes, endnotes, endnotes],
      measurer,
      producer: 'balanced-exact-row-footnote',
    },
  });
}

test.each([14, 15])('the row keeps its height beside a footnote in mode %i', (mode) => {
  const heights = layout([2484], mode).pages.flatMap((page) =>
    page.fragments.flatMap((fragment) =>
      fragment.kind === 'table' ? fragment.rows.map((placed) => placed.box.height) : []
    )
  );
  // 124.2pt, plus the 1pt closing border of the table.
  expect(heights).toEqual([expect.closeTo(125.2, 1)]);
});
