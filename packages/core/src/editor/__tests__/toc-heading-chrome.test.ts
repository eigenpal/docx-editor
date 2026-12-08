// The heading inside a table of contents content control (`w:sdt`, ECMA-376 §17.5.2.29, with
// `w:docPartObj`, §17.5.2.13, gallery "Table of Contents", §17.5.2.11) gets the TOC chrome:
// hover, the label tab at the caret, and the right-click refresh. It holds no field text
// (`TOC`, §17.16.5.68), so it stays editable.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { detectBodyTocs, paragraphTextOf } from '@docx-editor.dev/core/store';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { toolbarCommandState } from '../toolbar-commands.ts';
import { docx } from './paginated-surface-fixtures.ts';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const para = (inner: string, style?: string) =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}${inner}</w:p>`;
const BEGIN =
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-1" \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>';
const END = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
const control = (inner: string) =>
  `<w:sdt><w:sdtPr><w:id w:val="7"/><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
const WHOLE =
  para(run('Before')) +
  control(
    para(run('Contents'), 'TOCHeading') +
      para(BEGIN + run('Alpha') + '<w:r><w:tab/></w:r>' + run('1'), 'TOC1') +
      para(END)
  ) +
  para(run('Alpha'), 'Heading1');
// The field begins after text on its first line, so the chrome boxes the field alone.
const PARTIAL =
  para(run('Before')) +
  control(
    para(run('Contents'), 'TOCHeading') + para(run('Lead ') + BEGIN + run('Alpha')) + para(END)
  ) +
  para(run('Alpha'), 'Heading1');

const editors: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

function mount(body: string) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: docx(body) });
  editors.push(editor);
  const surface = editor.surface!;
  const idOf = (text: string) =>
    surface.session
      .paragraphIds()
      .find((id) => paragraphTextOf(surface.session.part(), id) === text)!;
  const element = (text: string) =>
    container.querySelector<HTMLElement>(`[data-paragraph-id="${idOf(text)}"]`)!;
  const caretIn = (text: string, offset = 1) => {
    const position = { paragraphId: idOf(text), offset };
    surface.setSelection({ anchor: position, head: position });
  };
  const chromes = () => [
    ...container.querySelectorAll<HTMLElement>('.docx-content-control-chrome[data-docx-toc]'),
  ];
  const chrome = () => chromes()[0]!;
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  return { editor, surface, element, caretIn, chrome, chromes, pages };
}

const hover = (target: Element) =>
  target.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
const rightClick = (target: Element) =>
  target.dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })
  );

test('hovering the heading hovers the TOC, as hovering a row does', () => {
  const { element, chrome } = mount(WHOLE);
  hover(element('Contents').querySelector('[data-start]')!);
  expect(chrome().hasAttribute('data-hover')).toBe(true);
  hover(element('Before').querySelector('[data-start]')!);
  expect(chrome().hasAttribute('data-hover')).toBe(false);
  hover(element('Alpha\t1').querySelector('[data-start]')!);
  expect(chrome().hasAttribute('data-hover')).toBe(true);
});

test('the caret in the heading shows the label tab, as the caret in a row does', () => {
  const { caretIn, chrome } = mount(WHOLE);
  caretIn('Before');
  expect(chrome().hasAttribute('data-active')).toBe(false);
  caretIn('Contents');
  expect(chrome().hasAttribute('data-active')).toBe(true);
  caretIn('Alpha\t1');
  expect(chrome().hasAttribute('data-active')).toBe(true);
  // The edge before the field begin is outside the refused region, as before.
  caretIn('Alpha\t1', 0);
  expect(chrome().hasAttribute('data-active')).toBe(false);
  caretIn('Alpha');
  expect(chrome().hasAttribute('data-active')).toBe(false);
});

test('a right-click on the heading offers Refresh table of contents', () => {
  const { editor, surface, element } = mount(WHOLE);
  const tocId = detectBodyTocs(surface.session.part())[0]!.id;
  rightClick(element('Contents'));
  expect(editor.snapshot().tocContext?.id).toBe(tocId);
  expect(toolbarCommandState(editor, 'insert.refreshToc').enabled).toBe(true);
  expect(editor.exec({ type: 'refreshToc', mode: 'entire' }).ok).toBe(true);
});

test('a keyboard context menu with the caret in the heading addresses the TOC', () => {
  const { editor, surface, caretIn, pages } = mount(WHOLE);
  caretIn('Contents');
  rightClick(pages);
  expect(editor.snapshot().tocContext?.id).toBe(detectBodyTocs(surface.session.part())[0]!.id);
});

test('with two tables of contents, each heading takes its own chrome', () => {
  const { caretIn, chromes } = mount(
    control(para(run('First'), 'TOCHeading') + para(BEGIN + run('Alpha')) + para(END)) +
      control(para(run('Second'), 'TOCHeading') + para(BEGIN + run('Beta')) + para(END)) +
      para(run('Alpha'), 'Heading1')
  );
  expect(chromes()).toHaveLength(2);
  caretIn('Second');
  expect(chromes().map((chrome) => chrome.hasAttribute('data-active'))).toEqual([false, true]);
  caretIn('First');
  expect(chromes().map((chrome) => chrome.hasAttribute('data-active'))).toEqual([true, false]);
});

test('the heading stays editable, and the rows stay read-only', () => {
  const { editor, surface, caretIn } = mount(WHOLE);
  caretIn('Contents', 8);
  expect(editor.exec({ type: 'insertText', text: ' page' }).ok).toBe(true);
  expect(surface.session.bodyText()).toContain('Contents page');
  caretIn('Alpha\t1', 2);
  expect(editor.exec({ type: 'insertText', text: 'X' }).ok).toBe(false);
  expect(detectBodyTocs(surface.session.part())).toHaveLength(1);
});

test('when the field fills part of a line, the heading is outside the TOC chrome', () => {
  const { editor, element, caretIn, chrome } = mount(PARTIAL);
  const lead = element('Lead Alpha');
  hover(element('Contents').querySelector('[data-start]')!);
  expect(chrome().hasAttribute('data-hover')).toBe(false);
  // The text before the field begin is outside the box, too.
  hover(lead.querySelector('[data-start="0"]')!);
  expect(chrome().hasAttribute('data-hover')).toBe(false);
  hover([...lead.querySelectorAll('[data-start]')].at(-1)!);
  expect(chrome().hasAttribute('data-hover')).toBe(true);
  caretIn('Contents');
  expect(chrome().hasAttribute('data-active')).toBe(false);
  rightClick(element('Contents'));
  expect(editor.snapshot().tocContext).toBeNull();
  // A command still finds the only TOC from the heading.
  expect(toolbarCommandState(editor, 'insert.refreshToc').enabled).toBe(true);
});
