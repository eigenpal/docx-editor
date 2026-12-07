// DocxEditor.PageNumbersDialog against the real engine: the form seeds from the selection's
// section, Apply writes one setPageNumbering command with the changed fields, and an Apply that
// changes nothing writes nothing.

// MUST be first: happy-dom registration happens on import.
import './dom-setup.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, expect, test } from 'bun:test';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { zipSync, strToU8 } from 'fflate';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.tsx';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.tsx';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.tsx';
import { DocxEditorPageNumbersDialog } from '../src/editor/DocxEditorPageNumbers.tsx';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const SECT = '<w:pgSz w:w="12240" w:h="15840"/>';

const TWO_SECTIONS = zipSync({
  '[Content_Types].xml': strToU8(
    `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
  ),
  '_rels/.rels': strToU8(
    `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
  ),
  'word/document.xml': strToU8(
    `<w:document xmlns:w="${W}"><w:body>` +
      `<w:p><w:pPr><w:sectPr>${SECT}</w:sectPr></w:pPr><w:r><w:t>Cover</w:t></w:r></w:p>` +
      '<w:p><w:r><w:t>Body</w:t></w:r></w:p>' +
      `<w:sectPr>${SECT}<w:pgNumType w:fmt="upperRoman"/></w:sectPr></w:body></w:document>`
  ),
});

afterEach(() => cleanup());

function mount() {
  let instance: DocxEditorInstance | null = null;
  let closed = 0;
  const tree = (open: boolean) => (
    <DocxEditorRoot
      document={TWO_SECTIONS}
      onReady={(editor) => (instance = editor as DocxEditorInstance)}
    >
      <DocxEditorPageNumbersDialog open={open} onClose={() => (closed += 1)} />
      <DocxEditorViewport>
        <DocxEditorContent />
      </DocxEditorViewport>
    </DocxEditorRoot>
  );
  const view = render(tree(false));
  const open = () => {
    const editor = instance!;
    const paragraphId = editor.surface!.session.paragraphIds()[1]!;
    act(() => {
      editor.surface!.setSelection({
        anchor: { paragraphId, offset: 0 },
        head: { paragraphId, offset: 0 },
      });
    });
    view.rerender(tree(true));
  };
  return { view, editor: () => instance!, open, closed: () => closed };
}

test('seeds from the section and restarts it at 1 in one undo step', () => {
  const { view, editor, open, closed } = mount();
  open();
  const format = view.getByLabelText('Number format') as HTMLSelectElement;
  expect(format.value).toBe('upperRoman');
  const radios = view.container.querySelectorAll<HTMLInputElement>('input[type="radio"]');
  expect(radios[0]!.checked).toBe(true);
  act(() => {
    fireEvent.change(format, { target: { value: 'lowerRoman' } });
    fireEvent.click(radios[1]!);
  });
  act(() => {
    fireEvent.click(view.getByText('Apply'));
  });
  expect(closed()).toBe(1);
  expect(editor().snapshot().pageSetup).toMatchObject({
    pageNumberFormat: 'lowerRoman',
    pageNumberStart: 1,
  });
  act(() => {
    editor().exec({ type: 'undo' });
  });
  expect(editor().snapshot().pageSetup?.pageNumberStart).toBeUndefined();
  expect(editor().snapshot().pageSetup?.pageNumberFormat).toBe('upperRoman');
});

test('refuses a start out of range, and an unchanged Apply writes nothing', () => {
  const { view, editor, open, closed } = mount();
  open();
  const radios = view.container.querySelectorAll<HTMLInputElement>('input[type="radio"]');
  const start = view.container.querySelector<HTMLInputElement>('input[type="number"]')!;
  act(() => {
    fireEvent.click(radios[1]!);
    fireEvent.change(start, { target: { value: '10000' } });
  });
  expect((view.getByText('Apply') as HTMLButtonElement).disabled).toBe(true);
  expect(view.container.querySelector('[data-docx-part="error"]')!.textContent).not.toBe('');
  act(() => {
    fireEvent.click(radios[0]!);
  });
  const before = editor().snapshot().pageSetup;
  act(() => {
    fireEvent.click(view.getByText('Apply'));
  });
  expect(closed()).toBe(1);
  expect(editor().snapshot().pageSetup).toBe(before);
});
