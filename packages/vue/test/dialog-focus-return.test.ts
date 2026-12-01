// The Vue twin of `packages/react/test/dialog-focus-return.test.tsx`: OK in the Paragraph and
// Page Setup dialogs returns focus to the document, so typing and undo work at once. Cancel
// returns it where it was: the menu trigger, or the document when chrome that kept its focus
// opened the dialog.

import './dom-setup.ts';

import { afterEach, describe, expect, test } from 'bun:test';
import { defineComponent, h, nextTick, ref } from 'vue';
import { strToU8, zipSync } from 'fflate';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorMenu } from '../src/editor/menu';
import {
  DocxEditorParagraphDialog,
  useParagraphDialog,
} from '../src/editor/DocxEditorParagraphDialog';
import { DocxEditorToolbar } from '../src/editor/toolbar';
import { mountEditorTree, type MountedEditor } from './helpers/mount';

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
      '<w:p><w:pPr><w:spacing w:before="240"/></w:pPr><w:r><w:t>Alpha beta</w:t></w:r></w:p>' +
      '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
      '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>' +
      '</w:sectPr></w:body></w:document>'
  ),
});

async function flush(): Promise<void> {
  await nextTick();
  for (let i = 0; i < 10; i++) await new Promise((r) => queueMicrotask(r));
  await new Promise((r) => setTimeout(r, 150));
}

const field = (label: string) =>
  document.querySelector(`[aria-label="${label}"]`) as HTMLInputElement;
const button = (text: string) =>
  [...document.querySelectorAll('button')].find((node) => node.textContent?.trim() === text)!;
const pages = (view: MountedEditor) => view.container.querySelector('.docx-pages');

async function type(label: string, value: string): Promise<void> {
  field(label).value = value;
  field(label).dispatchEvent(new Event('input', { bubbles: true }));
  await flush();
}

/** Put a caret in the text, then open a dialog from a menu, as a user does. */
async function openFromMenu(
  view: MountedEditor,
  editor: DocxEditorInstance,
  menu: string,
  slot: string
): Promise<HTMLButtonElement> {
  const surface = editor.surface!;
  const paragraphId = surface.session.paragraphIds()[0]!;
  surface.setSelection({ anchor: { paragraphId, offset: 3 }, head: { paragraphId, offset: 3 } });
  editor.focus();
  const trigger = view.container.querySelector(
    `[data-menu="${menu}"] .docx-menubar__trigger`
  ) as HTMLButtonElement;
  trigger.focus();
  trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await flush();
  (view.container.querySelector(`[data-slot="${slot}"]`) as HTMLElement).click();
  await flush();
  return trigger;
}

/** Put a caret at offset 3 of the first paragraph, and focus the document. */
function placeCaret(editor: DocxEditorInstance): void {
  const surface = editor.surface!;
  const paragraphId = surface.session.paragraphIds()[0]!;
  surface.setSelection({ anchor: { paragraphId, offset: 3 }, head: { paragraphId, offset: 3 } });
  editor.focus();
}

/**
 * Open the dialog from the line-spacing menu of the toolbar. The toolbar keeps focus in the
 * document, so the document is the opener.
 */
async function openFromLineSpacing(view: MountedEditor, editor: DocxEditorInstance) {
  placeCaret(editor);
  const root = view.container.querySelector('[data-slot="list.lineSpacing"]')!;
  (root.querySelector('button') as HTMLButtonElement).click();
  await flush();
  root.querySelector<HTMLButtonElement>('[data-slot="paragraph.dialog"]')!.click();
  await flush();
  expect(document.querySelector('[data-docx-dialog="paragraph"]')).not.toBeNull();
}

/** The caret is back in the document, at offset 3, so typing reaches it. */
function expectCaretInDocument(view: MountedEditor): void {
  expect(document.activeElement).toBe(pages(view));
  const native = document.getSelection()!;
  expect(pages(view)!.contains(native.anchorNode)).toBe(true);
  expect(native.anchorOffset).toBe(3);
  expect(native.isCollapsed).toBe(true);
}

async function undoFromKeyboard(): Promise<void> {
  // The editor keymap reads Mod as Ctrl or Cmd by platform; send the one it expects.
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  document.activeElement!.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'z',
      code: 'KeyZ',
      ctrlKey: !mac,
      metaKey: mac,
      bubbles: true,
      cancelable: true,
    })
  );
  await flush();
}

let view: MountedEditor | null = null;
afterEach(() => {
  view?.unmount();
  view = null;
  document.body.innerHTML = '';
});

describe('focus after a dialog closes (Vue)', () => {
  test('OK in the Paragraph dialog returns focus to the document, and undo works', async () => {
    view = mountEditorTree(() => h(DocxEditorMenu), SOURCE);
    await flush();
    const editor = view.editor();
    await openFromMenu(view, editor, 'format', 'paragraph.dialog');
    await type('Before', '24');
    button('OK').click();
    await flush();
    expect(editor.surface!.formatting().spaceBeforePt).toBe(24);
    expect(document.activeElement).toBe(pages(view));
    await undoFromKeyboard();
    expect(editor.surface!.formatting().spaceBeforePt).toBe(12);
  });

  test('Cancel in the Paragraph dialog returns focus to the menu trigger', async () => {
    view = mountEditorTree(() => h(DocxEditorMenu), SOURCE);
    await flush();
    const editor = view.editor();
    const trigger = await openFromMenu(view, editor, 'format', 'paragraph.dialog');
    await type('Before', '24');
    button('Cancel').click();
    await flush();
    expect(editor.surface!.formatting().spaceBeforePt).toBe(12);
    expect(document.activeElement).toBe(trigger);
  });

  test('after OK, Cancel in the reopened Paragraph dialog returns focus to the trigger', async () => {
    view = mountEditorTree(() => h(DocxEditorMenu), SOURCE);
    await flush();
    const editor = view.editor();
    await openFromMenu(view, editor, 'format', 'paragraph.dialog');
    await type('Before', '24');
    button('OK').click();
    await flush();
    expect(document.activeElement).toBe(pages(view));
    // The OK of the first session must not decide where the second one returns focus.
    const trigger = await openFromMenu(view, editor, 'format', 'paragraph.dialog');
    button('Cancel').click();
    await flush();
    expect(document.querySelector('[data-docx-dialog="paragraph"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  test('Cancel over a focused document returns focus and the caret to the document', async () => {
    // The toolbar keeps focus in the document when it opens a dialog.
    const open = ref(false);
    view = mountEditorTree(() =>
      h(DocxEditorParagraphDialog, {
        open: open.value,
        onClose: () => {
          open.value = false;
        },
      })
    );
    await flush();
    const editor = view.editor();
    const surface = editor.surface!;
    const paragraphId = surface.session.paragraphIds()[0]!;
    surface.setSelection({ anchor: { paragraphId, offset: 3 }, head: { paragraphId, offset: 3 } });
    editor.focus();
    open.value = true;
    await flush();
    button('Cancel').click();
    await flush();
    expect(document.activeElement).toBe(pages(view));
    // The browser selection is back on the caret, so typing reaches it.
    const native = document.getSelection()!;
    expect(pages(view)!.contains(native.anchorNode)).toBe(true);
    expect(native.anchorOffset).toBe(3);
  });

  test('Enter from the line-spacing menu applies and returns focus to the document', async () => {
    view = mountEditorTree(() => h(DocxEditorToolbar), SOURCE);
    await flush();
    const editor = view.editor();
    await openFromLineSpacing(view, editor);
    await type('Before', '24');
    field('Before').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    );
    await flush();
    expect(document.querySelector('[data-docx-dialog="paragraph"]')).toBeNull();
    expect(editor.surface!.formatting().spaceBeforePt).toBe(24);
    expectCaretInDocument(view);
    await undoFromKeyboard();
    expect(editor.surface!.formatting().spaceBeforePt).toBe(12);
  });

  test('Cancel from the line-spacing menu returns focus and the caret to the document', async () => {
    view = mountEditorTree(() => h(DocxEditorToolbar), SOURCE);
    await flush();
    const editor = view.editor();
    await openFromLineSpacing(view, editor);
    await type('Before', '24');
    button('Cancel').click();
    await flush();
    expect(editor.surface!.formatting().spaceBeforePt).toBe(12);
    expectCaretInDocument(view);
  });

  test('apply() from a custom dialog layout returns focus to the document', async () => {
    const Custom = defineComponent({
      setup() {
        // Vue composables run in setup; this is not a React hook.
        // eslint-disable-next-line react-hooks/rules-of-hooks
        const dialog = useParagraphDialog();
        return () => [
          h('input', {
            'aria-label': 'Custom before',
            value: String(dialog.values.value.spaceBefore ?? ''),
            onInput: (event: Event) =>
              dialog.setValue('spaceBefore', Number((event.target as HTMLInputElement).value)),
          }),
          h('button', { type: 'button', onClick: () => dialog.apply() }, 'Save'),
        ];
      },
    });
    const open = ref(false);
    view = mountEditorTree(() =>
      h(
        DocxEditorParagraphDialog,
        {
          open: open.value,
          onClose: () => {
            open.value = false;
          },
        },
        { default: () => h(Custom) }
      )
    );
    await flush();
    const editor = view.editor();
    placeCaret(editor);
    open.value = true;
    await flush();
    await type('Custom before', '24');
    button('Save').click();
    await flush();
    expect(editor.surface!.formatting().spaceBeforePt).toBe(24);
    expectCaretInDocument(view);
  });

  test('Apply in Page Setup returns focus to the document, and undo works', async () => {
    view = mountEditorTree(() => h(DocxEditorMenu), SOURCE);
    await flush();
    const editor = view.editor();
    await openFromMenu(view, editor, 'file', 'file.pageSetup');
    await type('Top', '2');
    (document.querySelector('[data-docx-part="apply"]') as HTMLButtonElement).click();
    await flush();
    expect(editor.getPageSetup()!.marginsTwips.top).toBe(2880);
    expect(document.activeElement).toBe(pages(view));
    await undoFromKeyboard();
    expect(editor.getPageSetup()!.marginsTwips.top).toBe(1440);
  });
});
