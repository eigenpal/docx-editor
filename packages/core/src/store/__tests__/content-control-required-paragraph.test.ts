// A block content control removed with its content never leaves a container without the
// paragraph it must keep.
//
// A table cell holds at least one block-level element (CT_Tc, §17.4.65) and ends with a
// paragraph. A header or footer (CT_HdrFtr) and a note (CT_FtnEdn) hold at least one block too.
// The removal leaves one empty paragraph where the control was, for every caller of
// `removeContentControl`.

import { describe, expect, test } from 'bun:test';
import { contentControlsIn, readOoxmlPart, serializeOoxmlPart, type OoxmlPart } from '../index.ts';
import { applyTreeOp } from '../store/tree-op-apply.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const NS = `xmlns:w="${W}" xmlns:w14="${W14}"`;

const MAIN = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
const HEADER = 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml';
const NOTES = 'application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml';

function part(xml: string, name = '/word/document.xml', contentType = MAIN): OoxmlPart {
  const read = readOoxmlPart(xml, { name, contentType });
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}

const body = (inner: string) => part(`<w:document ${NS}><w:body>${inner}</w:body></w:document>`);
const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const sdt = (inner: string) =>
  `<w:sdt><w:sdtPr><w:tag w:val="box"/></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
const table = (cell: string) =>
  `<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc>${cell}</w:tc></w:tr></w:tbl>`;

/** Remove the control at `index` in document order, and the saved markup. */
function remove(source: OoxmlPart, keepContent = false, index = 0) {
  const control = contentControlsIn(source.root)[index]!.node;
  const result = applyTreeOp(source, {
    op: 'removeContentControl',
    controlId: control.id,
    keepContent,
  });
  if (!result.ok) throw new Error(result.reason);
  return { result, xml: serializeOoxmlPart(result.part) };
}

/** The markup of the first `w:tc`, without paragraph identity attributes. */
function cellOf(xml: string): string {
  const start = xml.indexOf('<w:tc>');
  const end = xml.indexOf('</w:tc></w:tr>', start) + '</w:tc>'.length;
  return xml.slice(start, end).replace(/ w14:\w+="[^"]*"/g, '');
}

describe('removing a control with its content leaves the paragraph a container needs', () => {
  test('a control that is the only block of a cell leaves an empty paragraph', () => {
    const { result, xml } = remove(body(table(sdt(p('inside'))) + p('after')));
    expect(cellOf(xml)).toBe('<w:tc><w:p/></w:tc>');
    expect(xml).toMatch(/<w:tc><w:p w14:paraId="[0-9A-F]{8}" w14:textId="[0-9A-F]{8}"\/>/);
    expect(result.effect.created).toHaveLength(1);
  });

  test('a control after a table at the end of a cell leaves a paragraph after the table', () => {
    const { xml } = remove(body(table(table(p('nested')) + sdt(p('inside'))) + p('after')));
    // The nested table closes, then the outer cell holds the empty paragraph.
    expect(xml.replace(/ w14:\w+="[^"]*"/g, '')).toContain('</w:tbl><w:p/></w:tc></w:tr></w:tbl>');
  });

  test('a control inside another control leaves the paragraph inside the outer one', () => {
    const { xml } = remove(body(table(sdt(sdt(p('inside')))) + p('after')), false, 1);
    expect(cellOf(xml)).toContain('<w:sdtContent><w:p/></w:sdtContent>');
  });

  test('a cell that keeps another paragraph gets no extra one', () => {
    const { result, xml } = remove(body(table(p('kept') + sdt(p('inside'))) + p('after')));
    expect(cellOf(xml)).toBe('<w:tc><w:p><w:r><w:t>kept</w:t></w:r></w:p></w:tc>');
    expect(result.effect.created).toHaveLength(0);
  });

  test('keeping the content leaves the content, not an empty paragraph', () => {
    const { xml } = remove(body(table(sdt(p('inside'))) + p('after')), true);
    expect(cellOf(xml)).toBe('<w:tc><w:p><w:r><w:t>inside</w:t></w:r></w:p></w:tc>');
  });

  test('a control that is the whole body leaves a paragraph before the section properties', () => {
    const { xml } = remove(body(sdt(p('inside')) + '<w:sectPr/>'));
    expect(xml.replace(/ w14:\w+="[^"]*"/g, '')).toContain('<w:body><w:p/><w:sectPr/></w:body>');
  });

  test('a control that is the whole header leaves a paragraph', () => {
    const header = part(`<w:hdr ${NS}>${sdt(p('inside'))}</w:hdr>`, '/word/header1.xml', HEADER);
    const { xml } = remove(header);
    expect(xml.replace(/ w14:\w+="[^"]*"/g, '')).toContain('<w:p/></w:hdr>');
  });

  test('a control that is the whole footnote leaves a paragraph', () => {
    const notes = part(
      `<w:footnotes ${NS}><w:footnote w:id="1">${sdt(p('inside'))}</w:footnote></w:footnotes>`,
      '/word/footnotes.xml',
      NOTES
    );
    const { xml } = remove(notes);
    expect(xml.replace(/ w14:\w+="[^"]*"/g, '')).toContain(
      '<w:footnote w:id="1"><w:p/></w:footnote>'
    );
  });

  test('an inline control is removed from its paragraph with nothing added', () => {
    const { xml } = remove(
      body(table(`<w:p>${sdt('<w:r><w:t>in</w:t></w:r>')}</w:p>`) + p('after'))
    );
    expect(cellOf(xml)).toBe('<w:tc><w:p/></w:tc>');
  });
});

describe('deleting the last paragraph of a control that fills a cell', () => {
  test('is refused, so the cell keeps its paragraph', () => {
    const source = body(table(sdt(p('inside'))) + p('after'));
    const control = contentControlsIn(source.root)[0]!.node;
    const content = control.kind === 'textValue' ? null : control.children.at(-1);
    const paragraph = content && content.kind !== 'textValue' ? content.children[0]! : null;
    const result = applyTreeOp(source, { op: 'deleteBlock', blockId: paragraph!.id });
    expect(result.ok ? 'applied' : result.reason).toBe('block-required');
  });
});
