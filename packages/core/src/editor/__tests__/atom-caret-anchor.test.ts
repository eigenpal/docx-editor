// A paragraph that ends in an atom (a field result or a note reference) gets an editable caret
// anchor after it, so an input-method composition there stays at the paragraph end (#2227).

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
import { expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/index.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../../layout/index.ts';
import { layoutContext } from '../../layout/__tests__/anchored-drawing-test-fixtures.ts';
import { paintSemanticLayout } from '../../output/semantic-paint.ts';
import { ATOM_CARET_ANCHOR_CLASS } from '../../output/semantic-paragraph-boundary.ts';
import { applySelectionToDom, positionFromDomPoint } from '../dom-selection.ts';
import { paintedTextIn } from '../surface-composition-readback.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const NAMESPACES =
  ' xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"' +
  ' xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"' +
  ' xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"' +
  ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const PAGE_FIELD =
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r>' +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>';

function paint(body: string): HTMLElement {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${W}"${NAMESPACES}><w:body>${body}</w:body></w:document>`,
    {
      name: '/word/document.xml',
      contentType: 'app/xml',
    }
  );
  if (!read.ok) throw new Error(read.reason);
  const layout = layoutSemanticDocument(read.part, 0, {
    measurer: createFixedMeasurer(6, 14),
    inlineDrawingLayout: layoutContext(read.part),
  });
  const container = document.createElement('div');
  document.body.append(container);
  paintSemanticLayout(container, layout, { scale: 1 });
  return container;
}

test('a paragraph that ends in a field result gets an editable anchor at the field end', () => {
  const container = paint(
    `<w:p><w:r><w:rPr><w:sz w:val="36"/></w:rPr><w:t>Page </w:t></w:r>${PAGE_FIELD}</w:p>` +
      '<w:p><w:r><w:t>Text</w:t></w:r></w:p>'
  );
  const [fieldLine, textLine] = [...container.querySelectorAll<HTMLElement>('.docx-line')];
  const atom = fieldLine!.querySelector<HTMLElement>('[data-docx-field]')!;
  const anchor = fieldLine!.querySelector<HTMLElement>(`.${ATOM_CARET_ANCHOR_CLASS}`)!;
  expect(atom.nextElementSibling).toBe(anchor);
  expect(anchor.dataset.start).toBe(atom.dataset.end);
  expect(anchor.dataset.end).toBe(atom.dataset.end);
  expect(anchor.dataset.paragraphId).toBe(atom.dataset.paragraphId);
  expect(anchor.getAttribute('contenteditable')).toBeNull();
  expect(anchor.textContent).toBe('');
  // The anchor holds the paragraph-end `<br>`, so the line has no second one.
  expect(anchor.querySelectorAll('br')).toHaveLength(1);
  expect(fieldLine!.querySelector('.docx-paragraph-boundary')).toBeNull();
  // The composing text takes the size of the text before the field.
  expect(anchor.style.fontSize).toBe(
    fieldLine!.querySelector<HTMLElement>('.layout-run:not([data-docx-field])')!.style.fontSize
  );
  // A paragraph that ends in text keeps its boundary furniture and gets no anchor.
  expect(textLine!.querySelector(`.${ATOM_CARET_ANCHOR_CLASS}`)).toBeNull();
  expect(textLine!.querySelectorAll('.docx-paragraph-boundary > br')).toHaveLength(1);
  container.remove();
});

test('the field end maps to the anchor, and text composed into it reads back after the field', () => {
  const container = paint(`<w:p><w:r><w:t>Page </w:t></w:r>${PAGE_FIELD}</w:p>`);
  const atom = container.querySelector<HTMLElement>('[data-docx-field]')!;
  const anchor = container.querySelector<HTMLElement>(`.${ATOM_CARET_ANCHOR_CLASS}`)!;
  const paragraphId = atom.dataset.paragraphId!;
  const end = Number(atom.dataset.end);
  const selection = document.getSelection()!;
  const position = { paragraphId, offset: end };
  expect(applySelectionToDom(container, { anchor: position, head: position }, selection)).toBe(
    true
  );
  expect(selection.anchorNode).toBe(anchor);
  expect(positionFromDomPoint(anchor, 0, container)).toEqual(position);

  // The browser composes a text node into the anchor, before its `<br>`.
  const composed = document.createTextNode('안녕');
  anchor.prepend(composed);
  expect(positionFromDomPoint(composed, 2, container)).toEqual(position);
  const modelText = `Page ${'\u0000'.repeat(end - 5)}`;
  expect(paintedTextIn(container, paragraphId, modelText, composed)).toBe(`${modelText}안녕`);
  container.remove();
});

test('a field followed by an inline picture keeps the boundary furniture and gets no anchor', () => {
  const picture =
    '<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="254000" cy="254000"/><wp:docPr id="1" name="p"/>' +
    '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
    '<pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="p"/><pic:cNvPicPr/></pic:nvPicPr>' +
    '<pic:blipFill><a:blip r:embed="img"/></pic:blipFill><pic:spPr><a:xfrm>' +
    '<a:ext cx="254000" cy="254000"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr></pic:pic>' +
    '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
  const container = paint(`<w:p><w:r><w:t>Page </w:t></w:r>${PAGE_FIELD}${picture}</w:p>`);
  const line = container.querySelector<HTMLElement>('.docx-line')!;
  expect(line.querySelector('.docx-inline-drawing-advance')).not.toBeNull();
  expect(line.querySelector(`.${ATOM_CARET_ANCHOR_CLASS}`)).toBeNull();
  expect(line.querySelectorAll('.docx-paragraph-boundary > br')).toHaveLength(1);
  container.remove();
});

test('a mixed-direction line keeps the boundary furniture and gets no anchor', () => {
  const container = paint(
    `<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:rPr><w:rtl/></w:rPr><w:t>שלום abc</w:t></w:r>${PAGE_FIELD}</w:p>`
  );
  const line = container.querySelector<HTMLElement>('.docx-line')!;
  expect(line.querySelector<HTMLElement>('[data-docx-field]')!.style.unicodeBidi).not.toBe('');
  expect(line.querySelector(`.${ATOM_CARET_ANCHOR_CLASS}`)).toBeNull();
  expect(line.querySelectorAll('.docx-paragraph-boundary > br')).toHaveLength(1);
  container.remove();
});
