// The numbering rows in the context menu: present on a numbered list item, absent elsewhere,
// and acting through the engine's `restartListNumbering` and `continueListNumbering`.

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
import { ContextMenu } from '../src/editor/contextmenu/index.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

const PARAGRAPHS = zipSync({
  '[Content_Types].xml': strToU8(
    `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
  ),
  '_rels/.rels': strToU8(
    `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
  ),
  'word/document.xml': strToU8(
    `<w:document xmlns:w="${W}"><w:body>` +
      ['One', 'Two', 'Three', 'Plain']
        .map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`)
        .join('') +
      '</w:body></w:document>'
  ),
});

const t = (key: string): string => key;

afterEach(() => cleanup());

function mount() {
  let instance: DocxEditorInstance | null = null;
  const view = render(
    <DocxEditorRoot
      document={PARAGRAPHS}
      onReady={(editor) => (instance = editor as DocxEditorInstance)}
    >
      <DocxEditorViewport>
        <DocxEditorContent />
        <ContextMenu t={t} />
      </DocxEditorViewport>
    </DocxEditorRoot>
  );
  return { view, editor: () => instance! };
}

function select(editor: DocxEditorInstance, from: number, to = from) {
  const ids = editor.surface!.session.paragraphIds();
  act(() => {
    editor.surface!.setSelection({
      anchor: { paragraphId: ids[from]!, offset: 1 },
      head: { paragraphId: ids[to]!, offset: 1 },
    });
  });
}

/** Put the caret in paragraph `index` and open the menu from the keyboard, which keeps it. */
function openAt(view: ReturnType<typeof render>, editor: DocxEditorInstance, index: number) {
  select(editor, index);
  act(() => {
    fireEvent.keyDown(view.container.querySelector('.docx-pages')!, { key: 'F10', shiftKey: true });
  });
}

const slots = (view: ReturnType<typeof render>) =>
  [...view.container.querySelectorAll<HTMLElement>('.docx-contextmenu [data-slot]')].map(
    (row) => row.dataset.slot
  );
const row = (view: ReturnType<typeof render>, slot: string) =>
  view.container.querySelector<HTMLElement>(`.docx-contextmenu [data-slot="${slot}"]`)!;
const markers = (editor: DocxEditorInstance) =>
  editor
    .surface!.layout()
    .pages.flatMap((page) => page.fragments)
    .flatMap((fragment) => (fragment.kind === 'paragraph' ? [fragment.marker?.text ?? null] : []));

test('the rows appear only on a numbered list item, and act through the engine', () => {
  const { view, editor } = mount();
  select(editor(), 0, 2);
  act(() => {
    expect(editor().exec({ type: 'toggleList', kind: 'ordered' }).ok).toBe(true);
  });
  expect(markers(editor())).toEqual(['1.', '2.', '3.', null]);

  openAt(view, editor(), 3);
  expect(slots(view)).not.toContain('list.restartNumbering');
  act(() => {
    fireEvent.keyDown(document, { key: 'Escape' });
  });

  openAt(view, editor(), 1);
  expect(slots(view)).toContain('list.restartNumbering');
  expect(slots(view)).toContain('list.continueNumbering');
  expect(row(view, 'list.restartNumbering').textContent).toContain('contextMenu.restartNumbering');
  // Item two is not the first of its list, so it has nothing to continue.
  expect(row(view, 'list.continueNumbering').getAttribute('aria-disabled')).toBe('true');
  act(() => {
    fireEvent.click(row(view, 'list.restartNumbering'));
  });
  expect(markers(editor())).toEqual(['1.', '1.', '2.', null]);

  openAt(view, editor(), 1);
  expect(row(view, 'list.restartNumbering').getAttribute('aria-disabled')).toBe('true');
  act(() => {
    fireEvent.click(row(view, 'list.continueNumbering'));
  });
  expect(markers(editor())).toEqual(['1.', '2.', '3.', null]);
});
