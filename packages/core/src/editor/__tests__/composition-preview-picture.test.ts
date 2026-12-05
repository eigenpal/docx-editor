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

test('a second line reads its picture origins before its own clip release', () => {
  const part = load(
    `<w:document ${NAMESPACES}><w:body><w:p>${TEXT}${PICTURE}</w:p>` +
      `<w:p><w:r><w:rPr><w:w w:val="50"/></w:rPr><w:tab/></w:r>${PICTURE}</w:p></w:body></w:document>`
  );
  const layout = layoutSemanticDocument(part, 1, {
    measurer: createFixedMeasurer(6, 14),
    inlineDrawingLayout: layoutContext(part),
  });
  const root = document.createElement('div');
  document.body.append(root);
  paintSemanticLayout(root, layout, { scale: 1 });
  const [first, second] = [...root.querySelectorAll<HTMLElement>('.docx-line')];
  const tab = second!.querySelector<HTMLElement>('.layout-run')!;
  const spacer = second!.querySelector<HTMLElement>('.docx-inline-drawing-advance')!;
  const drawing = second!.querySelector<HTMLElement>(':scope > [data-drawing-node-id]')!;
  Object.defineProperty(tab, 'offsetWidth', {
    get: () => parseFloat(tab.style.minWidth || tab.style.width),
    configurable: true,
  });
  // happy-dom has no layout. Released, the compressed tab box is wider than its advance and
  // pushes the spacer; composed text moves it 8px from where it was painted.
  let composed = false;
  Object.defineProperty(spacer, 'offsetLeft', {
    get: () => (composed ? 20 : tab.style.overflow === 'visible' ? 18 : 12),
    configurable: true,
  });
  const preview = createCompositionPreview(root);
  const firstText = first!.querySelector<HTMLElement>('.layout-run')!.firstChild as Text;
  caretAfter(firstText, 2);
  preview.track(); // a composition on the first line records its origins
  const text = tab.firstChild as Text;
  caretAfter(text, text.length);
  preview.track(); // then the caret moves to the second line
  composed = true;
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

test('a horizontally scaled run grows by the scaled width of composed text, and back after', () => {
  // `w:w` (CT_TextScale, ECMA-376 Part 1 17.3.2.43) at 150 percent.
  const { root, line } = painted(
    `<w:r><w:rPr><w:w w:val="150"/></w:rPr><w:t>ab</w:t></w:r>${PICTURE}`
  );
  const run = line.querySelector<HTMLElement>('.layout-run')!;
  expect(run.style.transform).toBe('scaleX(1.5)');
  const original = { width: run.style.width, marginRight: run.style.marginRight };
  const advance = parseFloat(run.style.width);
  // happy-dom has no layout: the content width is what the text would make it.
  let content = advance / 1.5;
  Object.defineProperty(run, 'offsetWidth', { get: () => content, configurable: true });
  const preview = createCompositionPreview(root);
  const text = run.firstChild as Text;
  caretAfter(text, 2);
  preview.track(); // compositionstart: the box keeps its painted advance
  expect(content + parseFloat(run.style.marginRight)).toBeCloseTo(advance, 6);
  text.data = 'ab안';
  content += 8;
  caretAfter(text, 3);
  preview.track();
  // The box takes 8px of content stretched to 12px.
  expect(run.style.width).toBe('auto');
  expect(content + parseFloat(run.style.marginRight)).toBeCloseTo(advance + 12, 6);
  preview.restore();
  expect(run.style.width).toBe(original.width);
  expect(run.style.marginRight).toBe(original.marginRight);
  root.remove();
});

test('an unscaled run keeps its box while text is composed into it', () => {
  const { root, line } = painted(`${TEXT}${PICTURE}`);
  const run = line.querySelector<HTMLElement>('.layout-run')!;
  const before = run.getAttribute('style');
  const preview = createCompositionPreview(root);
  caretAfter(run.firstChild!, 2);
  preview.track();
  expect(run.getAttribute('style')).toBe(before);
  preview.restore();
  root.remove();
});

test('a scaled run repainted in the middle of a composition still clears the composed text', () => {
  const { root, line } = painted(
    `<w:r><w:rPr><w:w w:val="150"/></w:rPr><w:t>ab</w:t></w:r>${PICTURE}`
  );
  const run = line.querySelector<HTMLElement>('.layout-run')!;
  const advance = parseFloat(run.style.width);
  // What a repaint paints: the run as layout gives it, before any preview style.
  const repainted = run.cloneNode(true) as HTMLElement;
  const preview = createCompositionPreview(root);
  caretAfter(run.firstChild!, 2);
  preview.track(); // compositionstart, on the run as first painted
  // A collaborator's edit repaints the run; the input method then writes into the new one,
  // which is first seen with the composed text already in it.
  run.replaceWith(repainted);
  const text = repainted.firstChild as Text;
  text.data = 'ab안';
  const content = advance / 1.5 + 8;
  Object.defineProperty(repainted, 'offsetWidth', { get: () => content, configurable: true });
  caretAfter(text, 3);
  preview.track();
  expect(content + parseFloat(repainted.style.marginRight)).toBeCloseTo(advance + 12, 6);
  preview.restore();
  expect(repainted.style.marginRight).toBe('');
  root.remove();
});

test('a scaled tab releases its clip with its unscaled width, and grows with composed text', () => {
  const { root, line } = painted(`<w:r><w:rPr><w:w w:val="150"/></w:rPr><w:tab/></w:r>${PICTURE}`);
  const tab = line.querySelector<HTMLElement>('.layout-run')!;
  if (tab.style.transform !== 'scaleX(1.5)' || tab.style.width === '') {
    root.remove();
    throw new Error(`unexpected tab paint: ${tab.getAttribute('style')}`);
  }
  const original = tab.getAttribute('style');
  const advance = parseFloat(tab.style.width);
  let content = advance / 1.5;
  Object.defineProperty(tab, 'offsetWidth', { get: () => content, configurable: true });
  const preview = createCompositionPreview(root);
  const text = tab.firstChild as Text;
  caretAfter(text, text.length);
  preview.track();
  // The tab's own box is its unscaled width; the transform draws it at the painted advance.
  expect(parseFloat(tab.style.tabSize)).toBeCloseTo(advance / 1.5, 6);
  text.data += '안';
  content += 8;
  caretAfter(text, text.length);
  preview.track();
  expect(content + parseFloat(tab.style.marginRight)).toBeCloseTo(advance + 12, 6);
  preview.restore();
  expect(tab.getAttribute('style')).toBe(original);
  root.remove();
});

test('a scaled tab on a shaped line takes the scale of its inner fill for its tab size', () => {
  // On a right-to-left line the run's transform moves to an inner fill span, so the run box
  // itself paints at scale 1.
  const { root, line } = painted(
    '<w:pPr><w:bidi/></w:pPr><w:r><w:rPr><w:rtl/><w:w w:val="150"/></w:rPr>' +
      '<w:t>אב</w:t><w:tab/><w:t>גד</w:t></w:r>'
  );
  const tab = [...line.querySelectorAll<HTMLElement>('.layout-run')].find(
    (run) => run.textContent === '\t'
  )!;
  const fill = tab.querySelector<HTMLElement>(':scope > [data-docx-clipped-fill]')!;
  expect(fill.style.transform).toBe('scaleX(1.5)');
  const original = tab.getAttribute('style');
  const preview = createCompositionPreview(root);
  const text = fill.firstChild as Text;
  caretAfter(text, text.length);
  preview.track();
  expect(parseFloat(tab.style.tabSize)).toBeCloseTo(parseFloat(tab.style.width) / 1.5, 6);
  preview.restore();
  expect(tab.getAttribute('style')).toBe(original);
  root.remove();
});

test('a compressed tab keeps its advance until text is composed, then grows by the scaled text', () => {
  const { root, line } = painted(`<w:r><w:rPr><w:w w:val="50"/></w:rPr><w:tab/></w:r>${PICTURE}`);
  const tab = line.querySelector<HTMLElement>('.layout-run')!;
  const advance = parseFloat(tab.style.width);
  // Released, the tab's own box is its unscaled width: twice its advance at 50 percent.
  let content = advance / 0.5;
  Object.defineProperty(tab, 'offsetWidth', { get: () => content, configurable: true });
  const preview = createCompositionPreview(root);
  const text = tab.firstChild as Text;
  caretAfter(text, text.length);
  preview.track();
  expect(content + parseFloat(tab.style.marginRight)).toBeCloseTo(advance, 6);
  text.data += '안';
  content += 8;
  caretAfter(text, text.length);
  preview.track();
  expect(content + parseFloat(tab.style.marginRight)).toBeCloseTo(advance + 4, 6);
  preview.restore();
  root.remove();
});

test('a scaled run with character spacing keeps its advance until text is composed', () => {
  // `w:spacing` (17.3.2.35) is added after the `w:w` stretch, so the run's natural width is not
  // its painted advance divided by the scale. The runs after it must not move at the start.
  const { root, line } = painted(
    `<w:r><w:rPr><w:w w:val="200"/><w:spacing w:val="40"/></w:rPr><w:t>ab</w:t></w:r>${PICTURE}`
  );
  const run = line.querySelector<HTMLElement>('.layout-run')!;
  expect(run.style.transform).toBe('scaleX(2)');
  expect(parseFloat(run.style.letterSpacing)).toBeGreaterThan(0);
  const advance = parseFloat(run.style.width) + (parseFloat(run.style.marginRight) || 0);
  const spacing = parseFloat(run.style.letterSpacing);
  // Two glyphs of 6px each plus the spacing after each, before the stretch.
  let content = 12 + 2 * spacing;
  Object.defineProperty(run, 'offsetWidth', { get: () => content, configurable: true });
  const preview = createCompositionPreview(root);
  const text = run.firstChild as Text;
  caretAfter(text, 2);
  preview.track(); // compositionstart
  expect(content + parseFloat(run.style.marginRight)).toBeCloseTo(advance, 6);
  text.data = 'ab안';
  content += 8;
  caretAfter(text, 3);
  preview.track();
  expect(content + parseFloat(run.style.marginRight)).toBeCloseTo(advance + 16, 6);
  preview.restore();
  root.remove();
});
