// The Vue twin of the multi-section cases in `packages/react/test/page-setup-dialog.test.tsx`:
// Apply sends only the changed fields, so "Whole document" keeps what other sections differ in.

import './dom-setup.ts';

import { afterEach, describe, expect, test } from 'bun:test';
import { createApp, h, nextTick, ref } from 'vue';
import { zipSync, strToU8 } from 'fflate';
import type { Editor } from '@docx-editor.dev/core/contracts/editor';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport';
import { DocxEditorContent } from '../src/editor/DocxEditorContent';
import { DocxEditorPageSetupDialog } from '../src/editor/DocxEditorPageSetup';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

// Section 1 is portrait Letter with one-inch margins; section 2 is landscape with half-inch
// margins.
const MIXED = zipSync({
  '[Content_Types].xml': strToU8(
    `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
  ),
  '_rels/.rels': strToU8(
    `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
  ),
  'word/document.xml': strToU8(
    `<w:document xmlns:w="${W}"><w:body>` +
      '<w:p><w:pPr><w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
      '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:pPr>' +
      '<w:r><w:t>portrait section</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>landscape section</w:t></w:r></w:p>' +
      '<w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/>' +
      '<w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/></w:sectPr>' +
      '</w:body></w:document>'
  ),
});

async function flush(): Promise<void> {
  await nextTick();
  for (let i = 0; i < 10; i++) await new Promise((r) => queueMicrotask(r));
  await new Promise((r) => setTimeout(r, 150));
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function mount() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const open = ref(false);
  const ready: DocxEditorInstance[] = [];
  const app = createApp({
    render: () =>
      h(
        DocxEditorRoot,
        {
          document: MIXED,
          onReady: (editor: Editor) => ready.push(editor as DocxEditorInstance),
        },
        {
          default: () => [
            h(DocxEditorViewport, null, {
              default: () => [
                h(DocxEditorContent),
                h(DocxEditorPageSetupDialog, {
                  open: open.value,
                  onClose: () => {
                    open.value = false;
                  },
                }),
              ],
            }),
          ],
        }
      ),
  });
  app.mount(container);
  cleanups.push(() => {
    app.unmount();
    container.remove();
  });
  return { container, open, editor: () => ready[0]! };
}

const field = (container: HTMLElement, label: string) =>
  container.querySelector(`[aria-label="${label}"]`) as HTMLInputElement;
const applyButton = (container: HTMLElement) =>
  container.querySelector('[data-docx-part="apply"]') as HTMLButtonElement;

describe('Vue DocxEditor.PageSetupDialog', () => {
  test('Apply to: whole document writes only the changed fields to sections that differ', async () => {
    const view = mount();
    await flush();
    view.open.value = true;
    await flush();
    const top = field(view.container, 'Top');
    top.value = '0.75';
    top.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    applyButton(view.container).click();
    await flush();
    expect(view.open.value).toBe(false);
    expect(view.editor().getPageSetup()).toMatchObject({
      orientation: 'portrait',
      marginsTwips: { top: 1080, right: 1440, bottom: 1440, left: 1440 },
    });
    const second = view.editor().surface!.session.paragraphIds()[1]!;
    view.editor().surface!.setSelection({
      anchor: { paragraphId: second, offset: 0 },
      head: { paragraphId: second, offset: 0 },
    });
    await flush();
    expect(view.editor().getPageSetup()).toMatchObject({
      pageWidthTwips: 15840,
      pageHeightTwips: 12240,
      orientation: 'landscape',
      marginsTwips: { top: 1080, right: 720, bottom: 720, left: 720 },
    });
  });

  test('Apply with no change writes nothing and closes', async () => {
    const view = mount();
    await flush();
    view.open.value = true;
    await flush();
    const before = view.editor().getDocumentHandle().revision;
    applyButton(view.container).click();
    await flush();
    expect(view.open.value).toBe(false);
    expect(view.editor().getDocumentHandle().revision).toBe(before);
  });
});
