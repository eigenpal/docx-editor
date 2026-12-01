// Text composed on a line with right-to-left text (`w:bidi`, CT_OnOff, ECMA-376 Part 1
// 17.3.1.6; `w:rtl`, CT_OnOff, 17.3.2.30) keeps the run's box and moves the paint past it
// toward the paragraph's end edge, so the composed text never covers its neighbors.
// happy-dom has no layout: each test gives the boxes and the text width the browser would.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { createFixedMeasurer, layoutSemanticDocument } from '../../layout/semantic-layout.ts';
import { paintSemanticLayout } from '../../output/semantic-paint.ts';
import { createCompositionPreview } from '../surface-composition-preview.ts';
import { isPlacedLine, isPlacedRun } from '../surface-composition-bidi.ts';
import { load } from '../../layout/__tests__/anchored-drawing-test-fixtures.ts';

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const BIDI = '<w:pPr><w:bidi/></w:pPr>';
const rtl = (text: string) =>
  `<w:r><w:rPr><w:rtl/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const ltr = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;

function painted(paragraph: string): { root: HTMLElement; line: HTMLElement } {
  const part = load(`<w:document ${W}><w:body>${paragraph}</w:body></w:document>`);
  const layout = layoutSemanticDocument(part, 1, { measurer: createFixedMeasurer(6, 14) });
  const root = document.createElement('div');
  document.body.append(root);
  paintSemanticLayout(root, layout, { scale: 1 });
  return { root, line: root.querySelector<HTMLElement>('.docx-line')! };
}

/** Give an element the layout box the browser would. */
function place(element: HTMLElement, left: number, width: number): void {
  Object.defineProperty(element, 'offsetLeft', { get: () => left, configurable: true });
  Object.defineProperty(element, 'offsetWidth', { get: () => width, configurable: true });
}

/** Make every range measure `width()` wide: the painted width of the composing text. */
function measureText(width: () => number): void {
  const create = document.createRange.bind(document);
  document.createRange = () => {
    const range = create();
    range.getBoundingClientRect = () => ({ width: width() }) as DOMRect;
    return range;
  };
}

const createRange = document.createRange;
afterEach(() => {
  document.createRange = createRange;
});

function runOf(line: HTMLElement, text: string): HTMLElement {
  return [...line.querySelectorAll<HTMLElement>('[data-start]')].find(
    (run) => run.textContent === text
  )!;
}

function caretAtEnd(run: HTMLElement): void {
  const text = run.firstChild!;
  document.getSelection()!.setBaseAndExtent(text, 1, text, 1);
}

test('a right-to-left paragraph marks its lines, and its runs are placed', () => {
  const { root, line } = painted(`<w:p>${BIDI}${rtl('אב')}</w:p>`);
  expect(line.dataset.docxBidi).toBe('rtl');
  expect(isPlacedLine(line)).toBe(true);
  expect(isPlacedRun(runOf(line, 'אב'))).toBe(true);
  root.remove();
  const plain = painted(`<w:p>${ltr('ab')}</w:p>`);
  expect(plain.line.dataset.docxBidi).toBeUndefined();
  expect(isPlacedLine(plain.line)).toBe(false);
  plain.root.remove();
});

test('in a right-to-left paragraph, composed text moves the paint on its left', () => {
  const { root, line } = painted(
    `<w:p>${BIDI}${rtl('אב ')}<w:r><w:rPr><w:b/><w:rtl/></w:rPr><w:t>גד</w:t></w:r></w:p>`
  );
  const first = runOf(line, 'אב ');
  const second = runOf(line, 'גד');
  place(first, 88, 12);
  place(second, 76, 12);
  let width = 12;
  measureText(() => width);
  const preview = createCompositionPreview(root);
  caretAtEnd(first);
  preview.track(); // compositionstart
  width = 20;
  preview.track();
  // The run keeps its right edge and overflows to the left; the run on its left moves.
  expect(first.style.translate).toBe('');
  expect(second.style.translate).toBe('-8px 0');
  // A text box keeps its width: a wider box would move the runs after it in flow.
  expect(first.style.width).not.toBe('auto');
  preview.restore();
  expect(second.style.translate).toBe('');
  root.remove();
});

test('in a left-to-right paragraph, a right-to-left run moves itself and the paint on its right', () => {
  const { root, line } = painted(`<w:p>${ltr('ab ')}${rtl('אב')}${ltr('cd')}</w:p>`);
  const before = runOf(line, 'ab ');
  const composing = runOf(line, 'אב');
  const after = runOf(line, 'cd');
  place(before, 0, 18);
  place(composing, 18, 12);
  place(after, 30, 12);
  // happy-dom computes no direction from the inline style: give the run its own.
  composing.style.direction = 'rtl';
  let width = 12;
  measureText(() => width);
  const preview = createCompositionPreview(root);
  caretAtEnd(composing);
  preview.track();
  width = 18;
  preview.track();
  // A right-to-left run overflows to the left, so it moves right to keep its left edge.
  expect(composing.style.translate).toBe('6px 0');
  expect(after.style.translate).toBe('6px 0');
  expect(before.style.translate).toBe('');
  preview.restore();
  expect(composing.style.translate).toBe('');
  expect(after.style.translate).toBe('');
  root.remove();
});

test('text that still fits its painted box moves nothing', () => {
  const { root, line } = painted(
    `<w:p>${BIDI}${rtl('אב ')}<w:r><w:rPr><w:b/><w:rtl/></w:rPr><w:t>גד</w:t></w:r></w:p>`
  );
  const first = runOf(line, 'אב ');
  const second = runOf(line, 'גד');
  place(first, 88, 20);
  place(second, 76, 12);
  let width = 12;
  measureText(() => width);
  const preview = createCompositionPreview(root);
  caretAtEnd(first);
  preview.track();
  width = 18;
  preview.track();
  expect(second.style.translate).toBe('');
  preview.restore();
  root.remove();
});

test('text the browser writes into the run across the caret still moves its neighbors', () => {
  const { root, line } = painted(
    `<w:p>${BIDI}${rtl('אב ')}<w:r><w:rPr><w:b/><w:rtl/></w:rPr><w:t>גד</w:t></w:r>${rtl('הו')}</w:p>`
  );
  const first = runOf(line, 'אב ');
  const second = runOf(line, 'גד');
  const third = runOf(line, 'הו');
  place(first, 88, 12);
  place(second, 76, 12);
  place(third, 64, 12);
  let width = 12;
  measureText(() => width);
  const preview = createCompositionPreview(root);
  caretAtEnd(first);
  preview.track(); // compositionstart, at the end of the first run
  // The input method writes into the start of the second run.
  width = 20;
  caretAtEnd(second);
  preview.track();
  expect(third.style.translate).toBe('-8px 0');
  expect(first.style.translate).toBe('');
  preview.restore();
  root.remove();
});

test('runs inside a link move one by one, not as the link box', () => {
  const { root, line } = painted(
    `<w:p>${BIDI}${rtl('אב ')}<w:r><w:rPr><w:b/><w:rtl/></w:rPr><w:t>גד</w:t></w:r></w:p>`
  );
  const first = runOf(line, 'אב ');
  const linked = runOf(line, 'גד');
  // Paint wraps the runs of one link in an anchor (see `paintHyperlinkAnchor`).
  const link = document.createElement('a');
  linked.before(link);
  link.append(linked);
  place(first, 88, 12);
  place(linked, 76, 12);
  // An inline link box sits where flow puts it, at the line's left, never where its run is.
  place(link, 200, 12);
  let width = 12;
  measureText(() => width);
  const preview = createCompositionPreview(root);
  caretAtEnd(first);
  preview.track();
  width = 18;
  preview.track();
  expect(linked.style.translate).toBe('-6px 0');
  expect(link.style.translate).toBe('');
  preview.restore();
  root.remove();
});

test('an inline text box past the composed text moves as one box', () => {
  const { root, line } = painted(`<w:p>${BIDI}${rtl('אב')}</w:p>`);
  const run = runOf(line, 'אב');
  // An inline drawing paints absolutely over the line, with the runs of its own story inside.
  const drawing = document.createElement('div');
  drawing.dataset.drawingNodeId = 'd1';
  drawing.style.position = 'absolute';
  const story = document.createElement('span');
  story.dataset.start = '0';
  drawing.append(story);
  line.append(drawing);
  place(run, 88, 12);
  place(drawing, 20, 40);
  place(story, 0, 10);
  let width = 12;
  measureText(() => width);
  const preview = createCompositionPreview(root);
  caretAtEnd(run);
  preview.track();
  width = 17;
  preview.track();
  expect(drawing.style.translate).toBe('-5px 0');
  expect(story.style.translate).toBe('');
  preview.restore();
  root.remove();
});
