// Chrome that hears a change from outside the editor renders from the last finished layout.
//
// The Vue twin of `packages/react/test/published-reads-chrome.test.tsx`. The toolbar's `can()`
// and `isActive()` reads and `useEditorState` selectors run in the task of the change. They must
// not run the pending layout pass there; the pass runs in its own task, and the chrome renders
// again when it publishes.

import './dom-setup.ts';

import { afterEach, expect, test } from 'bun:test';
import { createApp, defineComponent, h } from 'vue';
import { zipSync, strToU8 } from 'fflate';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import type { Editor } from '@docx-editor.dev/core/contracts/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport';
import { DocxEditorContent } from '../src/editor/DocxEditorContent';
import { DocxEditorToolbar } from '../src/editor/toolbar';
import { useEditorState } from '../src/editor/useEditorState';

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

afterEach(() => {
  document.body.innerHTML = '';
});

const pending = (editor: DocxEditorInstance) =>
  editor.surface!.publishedLayout().revision !== editor.surface!.session.packageRevision();
const timers = async () => {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

test('toolbar and selectors render from the last finished layout until the pass publishes', async () => {
  let instance: DocxEditorInstance | null = null;
  let total = -1;
  const PageTotal = defineComponent({
    setup() {
      const value = useEditorState((snapshot) => snapshot.page.total);
      return () => {
        total = value.value;
        return h('span', String(value.value));
      };
    },
  });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const app = createApp({
    render: () =>
      h(
        DocxEditorRoot,
        {
          document: SOURCE,
          onReady: (editor: Editor) => (instance = editor as DocxEditorInstance),
        },
        {
          default: () => [
            h(DocxEditorToolbar),
            h(DocxEditorViewport, null, { default: () => [h(DocxEditorContent)] }),
            h(PageTotal),
          ],
        }
      ),
  });
  app.mount(container);
  try {
    await timers();
    const editor = instance!;
    const before = total;
    const [first] = editor.surface!.session.paragraphIds();
    editor.exec({
      type: 'setSelection',
      range: { anchor: { blockId: first!, offset: 0 }, head: { blockId: first!, offset: 0 } },
    });
    for (let i = 0; i < 12; i += 1) {
      editor.exec({ type: 'insertText', text: LONG });
      editor.exec({ type: 'splitParagraph' });
    }
    await timers();
    const grown = total;
    expect(grown).toBeGreaterThan(before);

    let reads = 0;
    const can = editor.can.bind(editor);
    editor.can = (...args) => ((reads += 1), can(...args));
    // An outside change: undo straight on the session, as another editor sharing the store does.
    while (editor.surface!.session.canUndo()) editor.surface!.session.undo();
    // Microtasks only: Vue hears the change and renders, but no timer task runs.
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    expect(reads).toBeGreaterThan(0);
    expect(pending(editor)).toBe(true);
    expect(total).toBe(grown);

    await timers();
    expect(pending(editor)).toBe(false);
    expect(total).toBe(before);
  } finally {
    app.unmount();
  }
});
