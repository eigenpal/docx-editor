// The "Copy formatting" context menu row arms the format painter for one application, the
// same as one press of the `format.painter` toolbar slot. It shows no shortcut, because the
// keyboard chord copies without arming. "Paste formatting" keeps applying the capture.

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

const SOURCE = zipSync({
  '[Content_Types].xml': strToU8(
    `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
  ),
  '_rels/.rels': strToU8(
    `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
  ),
  'word/document.xml': strToU8(
    `<w:document xmlns:w="${W}"><w:body>` +
      '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>bold</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>plain</w:t></w:r></w:p></w:body></w:document>'
  ),
});

const t = (key: string): string => key;

afterEach(() => cleanup());

function mount() {
  let instance: DocxEditorInstance | null = null;
  const view = render(
    <DocxEditorRoot
      document={SOURCE}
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

/** Select `[from, to)` in paragraph `index` and open the menu from the keyboard. */
function openAt(
  view: ReturnType<typeof render>,
  editor: DocxEditorInstance,
  index: number,
  to: number
) {
  const paragraphId = editor.surface!.session.paragraphIds()[index]!;
  act(() => {
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 0 },
      head: { paragraphId, offset: to },
    });
  });
  act(() => {
    fireEvent.keyDown(view.container.querySelector('.docx-pages')!, { key: 'F10', shiftKey: true });
  });
}

const row = (view: ReturnType<typeof render>, slot: string) =>
  view.container.querySelector<HTMLElement>(`.docx-contextmenu [data-slot="${slot}"]`)!;

test('the copy row arms the painter once, and the paste row still applies the capture', () => {
  const { view, editor } = mount();
  openAt(view, editor(), 0, 3);
  expect(row(view, 'format.copyFormatting').textContent).not.toContain('Shortcut');
  expect(row(view, 'format.pasteFormatting').textContent).toContain(
    'contextMenu.pasteFormattingShortcut'
  );
  act(() => {
    fireEvent.click(row(view, 'format.copyFormatting'));
  });
  expect(editor().snapshot().formatPainter).toEqual({ mode: 'once', level: 'run' });

  // Escape disarms; the capture stays for "Paste formatting".
  act(() => {
    fireEvent.keyDown(view.container.querySelector('.docx-pages')!, { key: 'Escape' });
  });
  expect(editor().snapshot().formatPainter?.mode).toBe('off');
  const bolds = () =>
    JSON.stringify(editor().surface!.session.part().root).match(/"localName":"b"/g)?.length ?? 0;
  const before = bolds();
  openAt(view, editor(), 1, 5);
  act(() => {
    fireEvent.click(row(view, 'format.pasteFormatting'));
  });
  expect(bolds()).toBeGreaterThan(before);
});
