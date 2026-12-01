// Text composed beside an inline picture (`w:drawing`, CT_Drawing, ECMA-376 Part 1 17.3.3.9)
// stays visible: the picture's paint takes no caret, bare composed text in a line gets a face,
// and the picture moves with the spacer that composed text pushes along.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { createFixedMeasurer, layoutSemanticDocument } from '../../layout/semantic-layout.ts';
import { paintSemanticLayout } from '../../output/semantic-paint.ts';
import { createCompositionPreview } from '../surface-composition-preview.ts';
import { layoutContext, load } from '../../layout/__tests__/anchored-drawing-test-fixtures.ts';

const NAMESPACES =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

/** An inline picture 100pt wide and 10pt tall. */
const PICTURE =
  '<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">' +
  '<wp:extent cx="1270000" cy="127000"/><wp:docPr id="1" name="p1"/>' +
  '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
  '<pic:pic><pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>' +
  '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
  '<pic:spPr><a:xfrm><a:ext cx="1270000" cy="127000"/></a:xfrm><a:prstGeom prst="rect"/>' +
  '</pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';

const TEXT = '<w:r><w:t>ab</w:t></w:r>';

function painted(content: string): { root: HTMLElement; line: HTMLElement } {
  const part = load(
    `<w:document ${NAMESPACES}><w:body><w:p>${content}</w:p></w:body></w:document>`
  );
  const layout = layoutSemanticDocument(part, 1, {
    measurer: createFixedMeasurer(6, 14),
    inlineDrawingLayout: layoutContext(part),
  });
  const root = document.createElement('div');
  document.body.append(root);
  paintSemanticLayout(root, layout, { scale: 1 });
  return { root, line: root.querySelector<HTMLElement>('.docx-line')! };
}

function caretAfter(node: Node, offset: number): void {
  document.getSelection()!.setBaseAndExtent(node, offset, node, offset);
}

test('an inline picture paints no editable boxes, and names its advance spacer', () => {
  const { root, line } = painted(`${TEXT}${PICTURE}`);
  const spacer = line.querySelector<HTMLElement>('.docx-inline-drawing-advance')!;
  const drawing = line.querySelector<HTMLElement>(':scope > [data-drawing-node-id]')!;
  expect(drawing.getAttribute('contenteditable')).toBe('false');
  expect(drawing.dataset.docxAdvanceParagraphId).toBe(spacer.dataset.drawingParagraphId);
  expect(drawing.dataset.docxAdvanceStart).toBe(spacer.dataset.drawingStart);
  root.remove();
});

test('bare text composed after a picture takes the face of the run before it', () => {
  const { root, line } = painted(`${TEXT}${PICTURE}`);
  const run = line.querySelector<HTMLElement>('.layout-run')!;
  const spacer = line.querySelector<HTMLElement>('.docx-inline-drawing-advance')!;
  expect(parseFloat(line.style.fontSize)).toBe(0);
  const preview = createCompositionPreview(root);
  const composed = document.createTextNode('안');
  spacer.after(composed);
  caretAfter(composed, 1);
  preview.track();
  expect(line.style.fontSize).toBe(run.style.fontSize);
  expect(line.style.fontFamily).toBe(run.style.fontFamily);
  preview.restore();
  expect(parseFloat(line.style.fontSize)).toBe(0);
  root.remove();
});

test('a picture moves with its spacer while text is composed before it, and back after', () => {
  const { root, line } = painted(`${TEXT}${PICTURE}`);
  const run = line.querySelector<HTMLElement>('.layout-run')!;
  const spacer = line.querySelector<HTMLElement>('.docx-inline-drawing-advance')!;
  const drawing = line.querySelector<HTMLElement>(':scope > [data-drawing-node-id]')!;
  // happy-dom has no layout: the spacer's offset is what composed text would make it.
  let offset = 12;
  Object.defineProperty(spacer, 'offsetLeft', { get: () => offset, configurable: true });
  const preview = createCompositionPreview(root);
  const text = run.firstChild as Text;
  caretAfter(text, 2);
  preview.track(); // compositionstart: the painted offsets
  text.data = 'ab안';
  offset = 20;
  caretAfter(text, 3);
  preview.track();
  expect(drawing.style.translate).toBe('8px 0');
  preview.restore();
  expect(drawing.style.translate).toBe('');
  root.remove();
});

test('a repaint before the first write keeps the spacer origin of the picture', () => {
  const { root, line } = painted(`${TEXT}${PICTURE}`);
  const run = line.querySelector<HTMLElement>('.layout-run')!;
  const spacer = line.querySelector<HTMLElement>('.docx-inline-drawing-advance')!;
  const drawing = line.querySelector<HTMLElement>(':scope > [data-drawing-node-id]')!;
  Object.defineProperty(spacer, 'offsetLeft', { get: () => 12, configurable: true });
  const preview = createCompositionPreview(root);
  caretAfter(run.firstChild!, 2);
  preview.track(); // compositionstart
  // A collaborator's paint replaces the spacer; then the input method writes.
  const repainted = spacer.cloneNode(true) as HTMLElement;
  Object.defineProperty(repainted, 'offsetLeft', { get: () => 20, configurable: true });
  spacer.replaceWith(repainted);
  preview.track();
  expect(drawing.style.translate).toBe('8px 0');
  preview.restore();
  root.remove();
});

test('a repaint that moves the picture and its spacer does not move the picture twice', () => {
  const { root, line } = painted(`${TEXT}${PICTURE}`);
  const run = line.querySelector<HTMLElement>('.layout-run')!;
  const spacer = line.querySelector<HTMLElement>('.docx-inline-drawing-advance')!;
  const drawing = line.querySelector<HTMLElement>(':scope > [data-drawing-node-id]')!;
  let spacerLeft = 12;
  let pictureLeft = 12;
  Object.defineProperty(spacer, 'offsetLeft', { get: () => spacerLeft, configurable: true });
  Object.defineProperty(drawing, 'offsetLeft', { get: () => pictureLeft, configurable: true });
  const preview = createCompositionPreview(root);
  caretAfter(run.firstChild!, 2);
  preview.track(); // compositionstart
  // A collaborator's text before the line lands in a paint: both move 30px.
  spacerLeft = 42;
  pictureLeft = 42;
  preview.track();
  expect(drawing.style.translate).toBe('');
  // Then the input method writes 8px of text before the picture.
  spacerLeft = 50;
  preview.track();
  expect(drawing.style.translate).toBe('8px 0');
  preview.restore();
  expect(drawing.style.translate).toBe('');
  root.remove();
});

test('bare text takes the face of a run, never of text painted inside a drawing', () => {
  const { root, line } = painted(`${PICTURE}${TEXT}`);
  const spacer = line.querySelector<HTMLElement>('.docx-inline-drawing-advance')!;
  const run = line.querySelector<HTMLElement>(':scope > .layout-run')!;
  // A text box story paints runs of its own inside the drawing's paint, after the flow.
  const drawing = line.querySelector<HTMLElement>(':scope > [data-drawing-node-id]')!;
  const story = document.createElement('span');
  story.dataset.start = '0';
  story.style.fontSize = '40px';
  drawing.append(story);
  // The drawing paint sits before the composed text, which sits before the spacer.
  const composed = document.createTextNode('안');
  spacer.before(composed);
  composed.before(drawing);
  caretAfter(composed, 1);
  const preview = createCompositionPreview(root);
  preview.track();
  expect(line.style.fontSize).toBe(run.style.fontSize);
  preview.restore();
  root.remove();
});
