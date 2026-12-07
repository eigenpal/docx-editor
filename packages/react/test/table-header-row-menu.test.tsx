// The context menu's "Repeat as header row" row (issue #2626): a checkbox row that shows whether
// the selected rows repeat as header rows (`w:tblHeader`, ECMA-376 Part 1, 17.4.49), and that is
// disabled with a localized reason while suggesting.

// MUST be first: happy-dom registration happens on import.
import './dom-setup.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, expect, test } from 'bun:test';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { strToU8, zipSync } from 'fflate';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { en } from '@docx-editor.dev/i18n';
import { reviewModule } from '../../pro/src/index';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.tsx';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.tsx';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.tsx';
import { ContextMenu } from '../src/editor/contextmenu/index.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const cell = (text: string) => `<w:tr><w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc></w:tr>`;

const TABLE = zipSync({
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
    `<w:document xmlns:w="${W}"><w:body>` +
      '<w:tbl><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid>' +
      cell('Head') +
      cell('Body') +
      '</w:tbl><w:p/></w:body></w:document>'
  ),
});

afterEach(cleanup);

function mount() {
  let editor: DocxEditorInstance | null = null;
  const view = render(
    <DocxEditorRoot
      document={TABLE}
      modules={[reviewModule()]}
      author="Reviewer"
      onReady={(ready) => {
        editor = ready as DocxEditorInstance;
      }}
    >
      <DocxEditorViewport>
        <DocxEditorContent />
        <ContextMenu t={(key: string) => key} />
      </DocxEditorViewport>
    </DocxEditorRoot>
  );
  const open = (paragraphIndex: number) => {
    act(() => {
      const paragraphId = editor!.surface!.session.paragraphIds()[paragraphIndex]!;
      editor!.surface!.setSelection({
        anchor: { paragraphId, offset: 1 },
        head: { paragraphId, offset: 1 },
      });
    });
    act(() => {
      const surface = view.container.querySelector<HTMLElement>('.docx-paginated-surface')!;
      fireEvent.contextMenu(surface, { clientX: 120, clientY: 140, button: 2 });
    });
    // The row stands in the Rows submenu of the table rows.
    const rowsParent = [
      ...view.container.querySelectorAll<HTMLElement>('.docx-contextmenu [aria-haspopup="menu"]'),
    ].find((parent) => parent.textContent?.includes('table.rows'))!;
    act(() => rowsParent.click());
    const submenu = document.getElementById(rowsParent.getAttribute('aria-controls')!)!;
    return submenu.querySelector<HTMLElement>('[data-slot="table.headerRow"]')!;
  };
  return { editor: () => editor!, open };
}

test('the row is a checkbox that turns the first row into a header row', () => {
  const { editor, open } = mount();
  let row = open(0);
  expect(row.getAttribute('role')).toBe('menuitemcheckbox');
  expect(row.getAttribute('aria-checked')).toBe('false');
  expect(row.textContent).toContain('table.repeatHeaderRow');
  act(() => row.click());
  expect(editor().isActive({ type: 'toggleHeaderRow' })).toBe(true);
  row = open(0);
  expect(row.getAttribute('aria-checked')).toBe('true');
  expect(row.hasAttribute('data-active')).toBe(true);
});

test('the row is disabled with the localized reason while suggesting', () => {
  const { editor, open } = mount();
  act(() => editor().setEditingMode('suggesting'));
  const row = open(0);
  expect(row.getAttribute('aria-disabled')).toBe('true');
  expect(row.getAttribute('title')).toBe(en.disabledReason.headerRowSuggesting);
});

test('the row is disabled with the localized reason below a body row', () => {
  const { open } = mount();
  const row = open(1);
  expect(row.getAttribute('aria-disabled')).toBe('true');
  expect(row.getAttribute('title')).toBe(en.disabledReason.headerRowsAtTop);
});
