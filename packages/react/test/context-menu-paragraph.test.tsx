// The Paragraph row of the context menu opens the Paragraph dialog, where the pagination
// settings `w:keepNext`, `w:keepLines`, and `w:pageBreakBefore` live (#2614).

import './dom-setup.ts';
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

const SOURCE = zipSync({
  '[Content_Types].xml': strToU8(
    `<Types xmlns="${CT}">` +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '</Types>'
  ),
  '_rels/.rels': strToU8(
    `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
  ),
  'word/document.xml': strToU8(
    `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>hello</w:t></w:r></w:p></w:body></w:document>`
  ),
});

afterEach(() => cleanup());

function mount(): { view: ReturnType<typeof render>; editor: () => DocxEditorInstance } {
  let instance: DocxEditorInstance | null = null;
  const view = render(
    <DocxEditorRoot
      document={SOURCE}
      onReady={(editor) => {
        instance = editor as DocxEditorInstance;
      }}
    >
      <DocxEditorViewport>
        <DocxEditorContent />
        <ContextMenu />
      </DocxEditorViewport>
    </DocxEditorRoot>
  );
  return { view, editor: () => instance! };
}

function openRow(view: ReturnType<typeof render>): HTMLElement {
  const surface = view.container.querySelector<HTMLElement>('.docx-paginated-surface')!;
  act(() => {
    fireEvent.contextMenu(surface, { clientX: 120, clientY: 140, button: 2 });
  });
  const row = view.container.querySelector<HTMLElement>(
    '.docx-contextmenu [data-slot="paragraph.dialog"]'
  );
  expect(row).not.toBeNull();
  return row!;
}

test('the Paragraph row opens the Paragraph dialog', () => {
  const { view } = mount();
  const row = openRow(view);
  expect(row.textContent).toContain('Paragraph…');
  expect(row.getAttribute('aria-disabled')).not.toBe('true');
  act(() => {
    fireEvent.click(row);
  });
  expect(view.container.querySelector('.docx-contextmenu')).toBeNull();
  expect(view.container.querySelector('[data-docx-dialog="paragraph"]')).not.toBeNull();
});

test('the Paragraph row is disabled with the reason in a read-only document', () => {
  const { view, editor } = mount();
  act(() => {
    editor().exec({ type: 'setEditingMode', mode: 'viewing' });
  });
  const row = openRow(view);
  expect(row.getAttribute('aria-disabled')).toBe('true');
});
