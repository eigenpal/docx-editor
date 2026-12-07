// A right-click anywhere on a table of contents addresses it: field text, a tab leader, the
// closing line, and the heading inside its content control (`w:docPartObj`, ECMA-376
// §17.5.2.13, gallery "Table of Contents", §17.5.2.11). Insert › Table of contents refuses
// while the document has a heading TOC (`TOC`, §17.16.5.68), and Refresh table of contents
// in the Insert menu rebuilds it.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { detectBodyTocs } from '@docx-editor.dev/core/store';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { toolbarCommandState } from '../toolbar-commands.ts';
import { docx } from './paginated-surface-fixtures.ts';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const tab = '<w:r><w:tab/></w:r>';
const para = (inner: string, style?: string) =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="9000"/></w:tabs></w:pPr>` : ''}${inner}</w:p>`;
const BEGIN =
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-1" \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>';
const END = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
const control = (inner: string) =>
  `<w:sdt><w:sdtPr><w:id w:val="7"/><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
const DOCUMENT =
  para(run('Before')) +
  control(
    para(run('Contents'), 'TOCHeading') +
      para(BEGIN + run('Alpha') + tab + run('1'), 'TOC1') +
      para(END)
  ) +
  para(run('Alpha'), 'Heading1');

const editors: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

function mount(body = DOCUMENT) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: docx(body) });
  editors.push(editor);
  return { editor, container };
}

const rightClickOn = (element: Element) =>
  element.dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })
  );

const paragraphWith = (container: HTMLElement, text: string) =>
  [...container.querySelectorAll<HTMLElement>('[data-paragraph-id]')].find(
    (element) => element.textContent === text
  )!;

test('a right-click on the heading, a row, its leader, or the closing line addresses the TOC', () => {
  const { editor, container } = mount();
  const tocId = detectBodyTocs(editor.surface!.session.part())[0]!.id;
  const row = [...container.querySelectorAll<HTMLElement>('[data-paragraph-id]')].find((element) =>
    element.textContent?.endsWith('Alpha\t1')
  )!;
  const closing = [...container.querySelectorAll<HTMLElement>('[data-paragraph-id]')].find(
    (element) => element.textContent === ''
  )!;
  const targets = [
    paragraphWith(container, 'Contents').querySelector('.layout-run')!,
    paragraphWith(container, 'Contents'),
    row.querySelector('.layout-run')!,
    row.querySelector('.docx-tab-leader') ?? row,
    closing,
  ];
  for (const target of targets) {
    rightClickOn(paragraphWith(container, 'Before'));
    expect(editor.snapshot().tocContext).toBeNull();
    rightClickOn(target);
    expect(editor.snapshot().tocContext?.id).toBe(tocId);
  }
});

test('text after the closing mark is not part of the TOC', () => {
  const { editor, container } = mount(
    para(run('Before')) +
      control(
        para(run('Contents'), 'TOCHeading') + para(BEGIN + run('Alpha') + tab + run('1'), 'TOC1')
      ) +
      para(END + run('Tail')) +
      para(run('Alpha'), 'Heading1')
  );
  const tail = paragraphWith(container, 'Tail');
  rightClickOn(tail.querySelector('.layout-run')!);
  expect(editor.snapshot().tocContext).toBeNull();
});

test('Insert › Table of contents refuses beside a heading TOC and offers a refresh', () => {
  const { editor, container } = mount();
  rightClickOn(paragraphWith(container, 'Before'));
  const reason = 'the document already has a table of contents; refresh it instead';
  expect(editor.can({ type: 'insertToc' })).toEqual({ ok: false, code: 'unsupported', reason });
  expect(editor.exec({ type: 'insertToc' })).toEqual({ ok: false, code: 'unsupported', reason });
  expect(toolbarCommandState(editor, 'insert.toc')).toMatchObject({
    enabled: false,
    disabledReason: reason,
  });
  expect(detectBodyTocs(editor.surface!.session.part())).toHaveLength(1);

  // The only TOC in the document is the one the Insert menu refreshes, from any caret.
  expect(toolbarCommandState(editor, 'insert.refreshToc').enabled).toBe(true);
  expect(editor.exec({ type: 'refreshToc', mode: 'entire' }).ok).toBe(true);
  expect(detectBodyTocs(editor.surface!.session.part())).toHaveLength(1);

  // With the TOC removed, Insert works again and Refresh has nothing to refresh.
  expect(editor.exec({ type: 'removeToc' }).ok).toBe(true);
  expect(toolbarCommandState(editor, 'insert.refreshToc').enabled).toBe(false);
  expect(editor.can({ type: 'insertToc' }).ok).toBe(true);
});

test('a list of figures does not block a new table of contents', () => {
  const { editor } = mount(
    para(run('Before')) +
      para(
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> TOC \\c "Figure" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
          run('Figure 1')
      ) +
      para(END) +
      para(run('Alpha'), 'Heading1')
  );
  const ids = editor.surface!.session.paragraphIds();
  editor.surface!.setSelection({
    anchor: { paragraphId: ids[3]!, offset: 0 },
    head: { paragraphId: ids[3]!, offset: 0 },
  });
  expect(editor.can({ type: 'insertToc' })).toEqual({ ok: true });
});

test('a wrapper control that holds a TOC and other content is not the TOC', () => {
  const wrapper = (inner: string) =>
    `<w:sdt><w:sdtPr><w:id w:val="9"/><w:richText/></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
  const { editor, container } = mount(
    wrapper(
      para(run('Intro')) +
        para(BEGIN + run('Alpha') + tab + run('1'), 'TOC1') +
        para(END) +
        para(run('Body text'))
    ) + para(run('Alpha'), 'Heading1')
  );
  rightClickOn(paragraphWith(container, 'Body text').querySelector('.layout-run')!);
  expect(editor.snapshot().tocContext).toBeNull();
  rightClickOn(paragraphWith(container, 'Intro'));
  expect(editor.snapshot().tocContext).toBeNull();
});

test('a gallery control nested in a wrapper still addresses its heading', () => {
  const wrapper = (inner: string) =>
    `<w:sdt><w:sdtPr><w:id w:val="9"/><w:richText/></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
  const { editor, container } = mount(
    wrapper(
      para(run('Intro')) +
        control(
          para(run('Contents'), 'TOCHeading') +
            para(BEGIN + run('Alpha') + tab + run('1'), 'TOC1') +
            para(END)
        )
    ) + para(run('Alpha'), 'Heading1')
  );
  rightClickOn(paragraphWith(container, 'Contents'));
  expect(editor.snapshot().tocContext).not.toBeNull();
  rightClickOn(paragraphWith(container, 'Intro'));
  expect(editor.snapshot().tocContext).toBeNull();
});

test('Insert names the real blocker in viewing mode, and Refresh names a missing TOC', () => {
  const { editor } = mount();
  editor.surface!.setEditingMode('view');
  expect(editor.can({ type: 'insertToc' })).toMatchObject({
    ok: false,
    reason: 'a table of contents can only be inserted in the editable document body',
  });
  const empty = mount(para(run('Before')) + para(run('Alpha'), 'Heading1')).editor;
  expect(empty.can({ type: 'refreshToc', mode: 'entire' })).toEqual({
    ok: false,
    code: 'notFound',
    reason: 'the document has no table of contents',
  });
});

test('a heading TOC the editor cannot rebuild says so', () => {
  // `\b` (a bookmark range) is a source switch the editor does not rebuild.
  const { editor } = mount(
    para(run('Before')) +
      para(
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-1" \\b part </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
          run('Alpha')
      ) +
      para(END) +
      para(run('Alpha'), 'Heading1')
  );
  expect(editor.can({ type: 'insertToc' }).ok).toBe(false);
  expect(editor.can({ type: 'refreshToc', mode: 'entire' })).toEqual({
    ok: false,
    code: 'unsupported',
    reason: 'the editor cannot refresh this table of contents',
  });
});
