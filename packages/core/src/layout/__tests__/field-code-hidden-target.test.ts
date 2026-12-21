// ECMA-376 Part 1: a complex field runs from w:fldChar (CT_FldChar, §17.16.18) begin to end.
// Its field codes are w:instrText (CT_Text, §17.16.23) up to separate. A paragraph wholly
// inside the field codes of a closed field has no fragment. The reader proves that from
// layout's block list, and answers false for every shape that only the pages can settle.

import { expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlNode, type OoxmlPart } from '@docx-editor.dev/core/store';
import type { FieldCodeView } from '../field-code-reach.ts';
import { insideFieldCodesProven } from '../field-code-hidden-target.ts';
import type { RevisionDisplayMode } from '../revision-projection.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const fldChar = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const instr = '<w:r><w:instrText xml:space="preserve"> SEQ Figure </w:instrText></w:r>';
const text = (value: string) => `<w:r><w:t>${value}</w:t></w:r>`;
const target = '<w:bookmarkStart w:id="1" w:name="T"/>';
const ins = (xml: string | null) => {
  const open = '<w:ins w:id="9" w:author="A" w:date="2026-01-01T00:00:00Z"';
  return xml === null ? open + '/>' : `${open}>${xml}</w:ins>`;
};
const p = (xml: string) => `<w:p>${xml}</w:p>`;
const before = p(text('Figure ') + fldChar('begin'));
const after = p(fldChar('separate') + text('1') + fldChar('end') + text(' Caption'));
const cell = (properties: string, xml: string) =>
  '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:tcPr>' +
  properties +
  '</w:tcPr>' +
  xml +
  '</w:tc></w:tr></w:tbl>';

function partOf(body: string): OoxmlPart {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${body}${p(text('tail'))}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

/** The id of the paragraph that holds the bookmark named T. */
function targetId(node: OoxmlNode, paragraph?: string): string | undefined {
  if (node.kind === 'textValue') return undefined;
  const here = node.kind === 'paragraph' ? node.id : paragraph;
  if (node.localName === 'bookmarkStart') return here;
  for (const child of node.children) {
    const found = targetId(child, here);
    if (found) return found;
  }
  return undefined;
}

function proven(body: string, displayMode: RevisionDisplayMode = 'all-markup'): boolean {
  const part = partOf(body);
  const view: FieldCodeView = {
    part,
    view: { displayMode, authorFilter: undefined, styles: undefined, numberingIndex: undefined },
    inLayoutScope: (read) => read(),
  };
  return insideFieldCodesProven(targetId(part.root)!, view);
}

const hidden = before + p(target + instr) + after;

test('a body paragraph wholly inside field codes is proven in every view', () => {
  for (const view of ['all-markup', 'proposed', 'original'] as const)
    expect(proven(hidden, view)).toBe(true);
  expect(proven(before + p(target + '<w:r><w:br w:type="page"/></w:r>' + instr) + after)).toBe(
    true
  );
});

test('a paragraph inside field codes in a table cell is proven', () => {
  expect(proven(cell('', hidden))).toBe(true);
  // A block-level w:customXml (CT_CustomXmlBlock, §17.5.1.6) is transparent.
  const wrapped = before + '<w:customXml w:element="x">' + p(target + instr) + '</w:customXml>';
  expect(proven(cell('', wrapped + after))).toBe(true);
});

test('shapes that only the pages can settle are not proven', () => {
  // The paragraph that holds begin lays out merged with the end of the field codes.
  expect(proven(p(target + text('Figure ') + fldChar('begin')) + p(instr) + after)).toBe(false);
  // An unclosed field generates no field (§17.16.18).
  expect(proven(before + p(target + instr))).toBe(false);
  // Plain text in the field codes keeps the paragraphs in the flow.
  expect(proven(before + p(target + text('visible')) + after)).toBe(false);
  // A w:sectPr (CT_SectPr, §17.6.17) keeps the paragraph, so sections do not move.
  expect(proven(before + p('<w:pPr><w:sectPr/></w:pPr>' + target + instr) + after)).toBe(false);
  // A w:vMerge (CT_VMerge, §17.4.84) cell places its content with the merge.
  expect(proven(cell('<w:vMerge w:val="restart"/>', hidden))).toBe(false);
  // A visible paragraph.
  expect(proven(p(target + text('Target')))).toBe(false);
});

test('a view that leaves out a tracked separate hides the target only in that view', () => {
  // A w:ins on the mark (CT_TrackChange, §17.13.5.20) with nothing else visible: Original
  // leaves the paragraph and its separate out, so the field codes run on to the target.
  const inserted =
    p(text('Figure ') + fldChar('begin') + instr) +
    p('<w:pPr><w:rPr>' + ins(null) + '</w:rPr></w:pPr>' + ins(fldChar('separate')));
  const rest = p(target + instr) + p(fldChar('end') + text('tail'));
  const body = inserted + cell('', p(text('cell'))) + rest;
  expect(proven(body, 'original')).toBe(true);
  expect(proven(body, 'all-markup')).toBe(false);
  // Without the table, Original merges the inserted paragraph into the target. A merge
  // member is drawn or not by the pages only.
  expect(proven(inserted + rest, 'original')).toBe(false);
});
