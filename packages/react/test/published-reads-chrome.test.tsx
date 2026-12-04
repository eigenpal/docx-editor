// Chrome that hears a change from outside the editor renders from the last finished layout.
//
// The toolbar's `can()` and `isActive()` reads and `useEditorState` selectors run in the task of
// the change. They must not run the pending layout pass there; the pass runs in its own task, and
// the chrome renders again when it publishes.

import './dom-setup.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, expect, test } from 'bun:test';
import { act, cleanup, render } from '@testing-library/react';
import { zipSync, strToU8 } from 'fflate';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.tsx';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.tsx';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.tsx';
import { DocxEditorToolbar } from '../src/editor/toolbar/index.ts';
import { useEditorState } from '../src/editor/useEditorState.ts';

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
    `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>Start</w:t></w:r></w:p></w:body></w:document>`
  ),
});
const LONG = 'Long text for several pages. '.repeat(40);

function PageTotal() {
  const total = useEditorState((snapshot) => snapshot.page.total);
  return <span data-testid="total">{total}</span>;
}

afterEach(cleanup);

const pending = (editor: DocxEditorInstance) =>
  editor.surface!.publishedLayout().revision !== editor.surface!.session.packageRevision();

test('toolbar and selectors render from the last finished layout until the pass publishes', async () => {
  let instance: DocxEditorInstance | null = null;
  const view = render(
    <DocxEditorRoot
      document={SOURCE}
      onReady={(editor) => (instance = editor as DocxEditorInstance)}
    >
      <DocxEditorToolbar overflow={false} />
      <DocxEditorViewport>
        <DocxEditorContent />
      </DocxEditorViewport>
      <PageTotal />
    </DocxEditorRoot>
  );
  await act(async () => {});
  const editor = instance!;
  const before = Number(view.getByTestId('total').textContent);
  await act(async () => {
    const [first] = editor.surface!.session.paragraphIds();
    editor.exec({
      type: 'setSelection',
      range: { anchor: { blockId: first!, offset: 0 }, head: { blockId: first!, offset: 0 } },
    });
    for (let i = 0; i < 12; i += 1) {
      editor.exec({ type: 'insertText', text: LONG });
      editor.exec({ type: 'splitParagraph' });
    }
  });
  const grown = Number(view.getByTestId('total').textContent);
  expect(grown).toBeGreaterThan(before);

  // An outside change: undo straight on the session, as another editor sharing the store does.
  let reads = 0;
  const can = editor.can.bind(editor);
  editor.can = (...args) => ((reads += 1), can(...args));
  // Outside `act`: an async `act` waits for a timer task, which would run the pass first.
  const flags = globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  flags.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    while (editor.surface!.session.canUndo()) editor.surface!.session.undo();
    // Microtasks only: React hears the change and renders, but no timer task runs.
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  } finally {
    flags.IS_REACT_ACT_ENVIRONMENT = true;
  }
  expect(reads).toBeGreaterThan(0);
  expect(pending(editor)).toBe(true);
  expect(Number(view.getByTestId('total').textContent)).toBe(grown);

  await act(async () => {
    for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(pending(editor)).toBe(false);
  expect(Number(view.getByTestId('total').textContent)).toBe(before);
});
