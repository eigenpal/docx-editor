// A page-positioned table (`w:tblpPr`, ECMA-376 Part 1, 17.4.57) whose anchor keeps whole-table
// placement stays whole when the margin band holds it. A footnote reserve that shortens the
// page's band must not turn that into a break: the test reads the margin band, as the break
// line itself does.

import { expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { readOoxmlPackage } from '../../store/package/ooxml-package.ts';
import { resolveNotesPart } from '../../store/package/note-references.ts';
import {
  resolveEndnoteProperties,
  resolveFootnoteProperties,
} from '../../store/package/note-properties.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import type { NotesLayoutInput } from '../note-pagination.ts';
import type { TableFragmentRecord } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

// A 648pt content box of 12pt lines.
const SECT =
  '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" ' +
  'w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';
const EXACT =
  '<w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr>';
const line = (text: string, run = '') => `<w:p>${EXACT}<w:r><w:t>${text}</w:t>${run}</w:r></w:p>`;

/** One row of `lines` 12pt lines, placed 297.8pt from the page top. */
const table = (lines: number) =>
  '<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="page" w:horzAnchor="margin" w:tblpY="5957"/>' +
  '<w:tblW w:type="dxa" w:w="9360"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/>' +
  '<w:bottom w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="9360"/></w:tblGrid><w:tr><w:tc><w:tcPr>' +
  '<w:tcW w:type="dxa" w:w="9360"/></w:tcPr>' +
  Array.from({ length: lines }, (_, index) => line(`row ${index}`)).join('') +
  '</w:tc></w:tr></w:tbl>';
// `w:pageBreakBefore` on the anchor keeps whole-table placement.
const anchor = `<w:p><w:pPr><w:pageBreakBefore/>${EXACT.slice(7, -8)}</w:pPr><w:r><w:t>tail</w:t></w:r></w:p>`;

function layout(body: string) {
  const bytes = zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rIdFn" Type="${R}/footnotes" Target="footnotes.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}${SECT}</w:body></w:document>`
    ),
    'word/footnotes.xml': strToU8(
      `<w:footnotes xmlns:w="${W}">` +
        '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>' +
        '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>' +
        `<w:footnote w:id="1">${line('One')}${line('Two')}${line('Three')}</w:footnote>` +
        '</w:footnotes>'
    ),
  });
  const loaded = readOoxmlPackage(bytes);
  if (!loaded.ok) throw new Error(loaded.reason);
  const part = loaded.package.parts.get(loaded.package.mainDocumentPart)!;
  const props = resolveFootnoteProperties(undefined, undefined);
  const endnoteProps = resolveEndnoteProperties(undefined, undefined);
  const measurer = createFixedMeasurer(6, 14);
  const notes: NotesLayoutInput = {
    footnotesPart: resolveNotesPart(loaded.package, 'footnote'),
    endnotesPart: null,
    footnotePropsBySection: [props],
    endnotePropsBySection: [endnoteProps],
    documentFootnoteProps: props,
    documentEndnoteProps: endnoteProps,
    measurer,
    producer: 'pinned-table-note-reserve-test',
  };
  return layoutSemanticDocument(part, 1, {
    measurer,
    notes,
    producer: notes.producer,
    compatibilityMode: 15,
  });
}

const tableParts = (body: string) =>
  layout(body).pages.flatMap((page) =>
    page.fragments.filter((fragment): fragment is TableFragmentRecord => fragment.kind === 'table')
  );

test('a footnote on the page does not break a table that the margin band holds', () => {
  // 53 lines are 636pt: the 648pt band holds them, the band less three note lines does not.
  const plain = tableParts(line('lead') + table(53) + anchor);
  const cited = tableParts(line('lead', '<w:footnoteReference w:id="1"/>') + table(53) + anchor);
  expect(plain).toHaveLength(1);
  expect(cited).toHaveLength(1);
  // A table taller than the margin band still breaks, footnote or not.
  expect(
    tableParts(line('lead', '<w:footnoteReference w:id="1"/>') + table(60) + anchor).length
  ).toBeGreaterThan(1);
});
