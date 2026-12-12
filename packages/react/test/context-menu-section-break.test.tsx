// Section break rows in the context menu: present at a paragraph that ends a section, absent
// elsewhere, and acting through the engine's `removeSectionBreak` and `setSectionBreakType`.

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
      '<w:p><w:r><w:t>Intro</w:t></w:r></w:p>' +
      '<w:p><w:pPr><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:pPr><w:r><w:t>End</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Next</w:t></w:r></w:p>' +
      '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body></w:document>'
  ),
});

const t = (key: string): string => key;

afterEach(() => cleanup());

function mount() {
  let instance: DocxEditorInstance | null = null;
  const view = render(
    <DocxEditorRoot
      document={TWO_SECTIONS}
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

/** Put the caret in paragraph `index` and open the menu from the keyboard, which keeps it. */
function openAt(view: ReturnType<typeof render>, editor: DocxEditorInstance, index: number) {
  const paragraphId = editor.surface!.session.paragraphIds()[index]!;
  act(() => {
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 1 },
      head: { paragraphId, offset: 1 },
    });
  });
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

test('the rows appear only on a paragraph that ends a section', () => {
  const { view, editor } = mount();
  openAt(view, editor(), 0);
  expect(slots(view)).not.toContain('section.removeBreak');
  act(() => {
    fireEvent.keyDown(document, { key: 'Escape' });
  });
  openAt(view, editor(), 1);
  expect(slots(view)).toContain('section.removeBreak');
  expect(slots(view)).toContain('section.breakType');
  expect(row(view, 'section.breakType').textContent).toContain(
    'contextMenu.sectionBreakToContinuous'
  );
});

test('the type row changes the break, and the delete row removes it', () => {
  const { view, editor } = mount();
  openAt(view, editor(), 1);
  act(() => {
    fireEvent.click(row(view, 'section.breakType'));
  });
  expect(editor().snapshot().sectionBreak).toBe('continuous');
  openAt(view, editor(), 1);
  expect(row(view, 'section.breakType').textContent).toContain(
    'contextMenu.sectionBreakToNextPage'
  );
  act(() => {
    fireEvent.click(row(view, 'section.removeBreak'));
  });
  expect(editor().snapshot().sectionBreak).toBeNull();
  expect(editor().surface!.session.bodyText().split('\n')).toEqual(['Intro', 'EndNext']);
});
