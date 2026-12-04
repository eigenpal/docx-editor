// Caret motion and Shift selection through a generated table of contents (TOC field;
// ECMA-376 Part 1, 17.16.5.68). The caret moves through its cached rows as through other
// text. Writes into the rows are refused, so the rows keep the field's generated result.

import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { docx } from './paginated-surface-fixtures.ts';
import type { NavigationCommand } from '../../layout/semantic-interaction.ts';
import { TOC_READ_ONLY_REFUSAL } from '../surface-toc-ranges.ts';

const run = (s: string) => `<w:r><w:t>${s}</w:t></w:r>`;
const begin =
  '<w:r><w:fldChar w:fldCharType="begin"/><w:instrText>TOC \\o "1-1" \\h</w:instrText><w:fldChar w:fldCharType="separate"/></w:r>';
const end = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
const bare = `<w:p>${begin}${run('Entry')}</w:p><w:p>${end}</w:p>`;
const controlled = `<w:sdt><w:sdtPr/><w:sdtContent>${bare}</w:sdtContent></w:sdt>`;

const editors: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

function mount(body: string) {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: docx(body),
  });
  editors.push(editor);
  const surface = editor.surface!;
  const ids = surface.session.paragraphIds();
  const at = (index: number, offset: number) => ({ paragraphId: ids[index]!, offset });
  const from = (index: number, offset: number, command: NavigationCommand, extend = false) => {
    surface.setSelection({ anchor: at(index, offset), head: at(index, offset) });
    surface.navigate(command, extend);
    return surface.state().selection;
  };
  return { editor, surface, at, from };
}

for (const [shape, toc] of [
  ['bare field', bare],
  ['content control', controlled],
] as const) {
  test(`Down, Up, Right, and Left step into the rows and out of them one line at a time (${shape})`, () => {
    const { at, from } = mount(`<w:p>${run('Before')}</w:p>${toc}<w:p>${run('After')}</w:p>`);
    // 0 Before, 1 the row "Entry", 2 the closing line, 3 After.
    expect(from(0, 5, 'down').head.paragraphId).toBe(at(1, 0).paragraphId);
    expect(from(0, 6, 'right').head).toEqual(at(1, 0));
    expect(from(1, 0, 'right').head).toEqual(at(1, 1));
    expect(from(1, 5, 'right').head).toEqual(at(2, 0));
    expect(from(2, 0, 'left').head).toEqual(at(1, 5));
    expect(from(2, 0, 'up').head.paragraphId).toBe(at(1, 0).paragraphId);
    expect(from(1, 0, 'left').head).toEqual(at(0, 6));
    expect(from(1, 2, 'down').head.paragraphId).toBe(at(2, 0).paragraphId);
  });
}

test('Shift+arrows extend the selection into the rows and shrink it back', () => {
  const { surface, at, from } = mount(
    `<w:p>${run('Before')}</w:p>${bare}<w:p>${run('After')}</w:p>`
  );
  expect(from(0, 6, 'right', true)).toEqual({ anchor: at(0, 6), head: at(1, 0) });
  surface.navigate('right', true);
  expect(surface.state().selection).toEqual({ anchor: at(0, 6), head: at(1, 1) });
  surface.navigate('left', true);
  surface.navigate('left', true);
  expect(surface.state().selection).toEqual({ anchor: at(0, 6), head: at(0, 6) });
});

test('Home, End, and word steps work inside a row', () => {
  const { at, from } = mount(
    `<w:p>${run('Before')}</w:p><w:p>${begin}${run('Entry one')}</w:p><w:p>${end}</w:p>`
  );
  expect(from(1, 3, 'lineEnd').head).toEqual(at(1, 9));
  expect(from(1, 3, 'lineStart').head).toEqual(at(1, 0));
  expect(from(1, 0, 'wordRight').head.paragraphId).toBe(at(1, 0).paragraphId);
  expect(from(1, 0, 'wordRight').head.offset).toBeGreaterThan(0);
});

test('Ctrl+Home and Ctrl+End reach the rows at either end of the document', () => {
  const { at, from } = mount(`${bare}<w:p>${run('After')}</w:p>`);
  expect(from(2, 3, 'documentStart').head).toEqual(at(0, 0));
  expect(from(2, 3, 'documentStart', true)).toEqual({ anchor: at(2, 3), head: at(0, 0) });
  const last = mount(
    `<w:p>${run('Before')}</w:p><w:p>${begin}${run('F1')}</w:p><w:p>${run('F2')}${end}</w:p>`
  );
  expect(last.from(0, 0, 'documentEnd').head).toEqual(last.at(2, 2));
});

test('Up and Down step through every row of a long TOC', () => {
  const rows = Array.from({ length: 12 }, (_, index) => `<w:p>${run(`Entry ${index + 2}`)}</w:p>`);
  const { surface, at, from } = mount(
    `<w:p>${run('Before')}</w:p><w:p>${begin}${run('Entry 1')}</w:p>${rows.join('')}<w:p>${end}${run('Heading')}</w:p>`
  );
  // 0 Before, 1-13 cached rows, 14 the end mark + "Heading".
  from(0, 3, 'down');
  for (let index = 1; index <= 13; index += 1) {
    expect(surface.state().selection.head.paragraphId).toBe(at(index, 0).paragraphId);
    surface.navigate('down');
  }
  expect(surface.state().selection.head.paragraphId).toBe(at(14, 0).paragraphId);
});

test('typing at a caret in a row is refused, so the generated rows stay as they are', () => {
  const { editor, surface, at } = mount(
    `<w:p>${run('Before')}</w:p>${bare}<w:p>${run('After')}</w:p>`
  );
  surface.setSelection({ anchor: at(1, 2), head: at(1, 2) });
  expect(editor.exec({ type: 'insertText', text: 'X' })).toMatchObject({
    ok: false,
    reason: TOC_READ_ONLY_REFUSAL,
  });
  expect(surface.session.bodyText()).toContain('Entry');
  expect(surface.session.bodyText()).not.toContain('EnXtry');
});

test('typing over a selection that covers the whole TOC replaces it', () => {
  const { editor, surface, at, from } = mount(
    `<w:p>${run('Before')}</w:p>${bare}<w:p>${run('After')}</w:p>`
  );
  from(0, 6, 'documentEnd', true);
  expect(surface.state().selection.head).toEqual(at(3, 5));
  expect(editor.exec({ type: 'insertText', text: 'X' })).toMatchObject({ ok: true });
  expect(surface.session.bodyText()).toBe('BeforeX');
});

test('arrows step past the placeholder of a TOC without cached rows', () => {
  const empty = `<w:p>${begin}</w:p><w:p>${end}</w:p>`;
  const { at, from } = mount(`<w:p>${run('Before')}</w:p>${empty}<w:p>${run('After')}</w:p>`);
  // 0 Before, 1 begin and separator only (the placeholder), 2 the hidden closing line, 3 After.
  // The placeholder is paint only, so the caret never stops in it.
  expect(from(0, 6, 'right').head).toEqual(at(3, 0));
  expect(from(3, 0, 'left').head).toEqual(at(0, 6));
  expect(from(0, 3, 'down').head.paragraphId).toBe(at(3, 0).paragraphId);
  expect(from(3, 3, 'up').head.paragraphId).toBe(at(0, 0).paragraphId);
});

test('Ctrl+Home, Ctrl+End, Page Up, and Page Down settle past an empty TOC at either end', () => {
  const empty = `<w:p>${begin}</w:p><w:p>${end}</w:p>`;
  const first = mount(`${empty}<w:p>${run('After text')}</w:p>`);
  // 0 the placeholder, 1 the hidden closing line, 2 After text.
  for (const command of ['documentStart', 'pageUp'] as const) {
    expect(first.from(2, 5, command).head).toEqual(first.at(2, 0));
    expect(first.from(2, 5, command, true)).toEqual({
      anchor: first.at(2, 5),
      head: first.at(2, 0),
    });
  }
  const last = mount(`<w:p>${run('Before')}</w:p>${empty}`);
  for (const command of ['documentEnd', 'pageDown'] as const) {
    expect(last.from(0, 2, command).head).toEqual(last.at(0, 6));
  }
});

test('a plain click on a row link places the caret only, also when text precedes the field', () => {
  const link = '<w:hyperlink w:anchor="_Toc1"><w:r><w:t>Introduction</w:t></w:r></w:hyperlink>';
  const heading =
    '<w:p><w:bookmarkStart w:id="1" w:name="_Toc1"/>' +
    `${run('Introduction')}<w:bookmarkEnd w:id="1"/></w:p>`;
  for (const first of [
    `<w:p>${begin}${link}</w:p>`,
    `<w:p>${run('Contents ')}${begin}${link}</w:p>`,
  ]) {
    const { editor, surface } = mount(`${first}<w:p>${end}</w:p>${heading}`);
    const anchor = editor.surface!.hostElement().querySelector<HTMLElement>('a.docx-hyperlink')!;
    // The pointer over the link marks it, so it shows the text cursor of a row. A pointer
    // event reads its target in the live tree, so the editor is mounted for it.
    let root: HTMLElement = anchor;
    while (root.parentElement) root = root.parentElement;
    document.body.append(root);
    anchor
      .querySelector('[data-start]')!
      .dispatchEvent(new MouseEvent('pointermove', { bubbles: true }));
    expect(anchor.hasAttribute('data-docx-toc-link')).toBe(true);
    const before = surface.state().selection;
    anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(surface.state().selection).toEqual(before);
    // Ctrl+click follows it to the bookmark on the heading.
    anchor.dispatchEvent(
      new MouseEvent('click', { ctrlKey: true, bubbles: true, cancelable: true })
    );
    expect(surface.state().selection.head.paragraphId).toBe(surface.session.paragraphIds()[2]);
    root.remove();
  }
});
