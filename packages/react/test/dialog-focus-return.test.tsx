// Where focus goes when the Paragraph and Page Setup dialogs close, against the real engine.
// OK returns it to the document, so typing and undo work at once. Cancel returns it where it
// was: the menu trigger, or the document when chrome that kept its focus opened the dialog.

// MUST be first: happy-dom registration happens on import.
import './dom-setup.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, describe, expect, test } from 'bun:test';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { zipSync, strToU8 } from 'fflate';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.tsx';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.tsx';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.tsx';
import { DocxEditorMenu } from '../src/editor/menu/index.ts';
import {
  DocxEditorParagraphDialog,
  useParagraphDialog,
} from '../src/editor/DocxEditorParagraphDialog.tsx';
import { DocxEditorToolbar } from '../src/editor/toolbar/index.ts';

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

function mount(chrome: 'menu' | 'toolbar' = 'menu') {
  let instance: DocxEditorInstance | null = null;
  const view = render(
    <DocxEditorRoot
      document={SOURCE}
      onReady={(editor) => {
        instance = editor as DocxEditorInstance;
      }}
    >
      {chrome === 'menu' ? <DocxEditorMenu /> : <DocxEditorToolbar />}
      <DocxEditorViewport>
        <DocxEditorContent />
      </DocxEditorViewport>
    </DocxEditorRoot>
  );
  return { view, editor: () => instance! };
}

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

const field = (label: string) =>
  document.querySelector(`[aria-label="${label}"]`) as HTMLInputElement;
const button = (text: string) =>
  [...document.querySelectorAll('button')].find((node) => node.textContent?.trim() === text)!;
const pages = (view: ReturnType<typeof render>) => view.container.querySelector('.docx-pages');

/** Put a caret in the text, then open a dialog from a menu, as a user does. */
async function openFromMenu(
  view: ReturnType<typeof render>,
  editor: DocxEditorInstance,
  menu: string,
  slot: string
): Promise<HTMLElement> {
  await act(async () => {
    const surface = editor.surface!;
    const paragraphId = surface.session.paragraphIds()[0]!;
    surface.setSelection({
      anchor: { paragraphId, offset: 3 },
      head: { paragraphId, offset: 3 },
    });
    editor.focus();
  });
  const trigger = [
    ...view.container.querySelectorAll<HTMLButtonElement>('.docx-menubar__trigger'),
  ].find((node) => node.textContent === menu)!;
  trigger.focus();
  await act(async () => {
    fireEvent.click(trigger);
  });
  await act(async () => {
    fireEvent.click(view.container.querySelector(`[data-slot="${slot}"]`)!);
  });
  return trigger;
}

/** Put a caret at offset 3 of the first paragraph, and focus the document. */
async function placeCaret(editor: DocxEditorInstance): Promise<void> {
  await act(async () => {
    const surface = editor.surface!;
    const paragraphId = surface.session.paragraphIds()[0]!;
    surface.setSelection({
      anchor: { paragraphId, offset: 3 },
      head: { paragraphId, offset: 3 },
    });
    editor.focus();
  });
}

/**
 * Open the dialog from the line-spacing menu of the toolbar. The toolbar keeps focus in the
 * document, so the document is the opener.
 */
async function openFromLineSpacing(view: ReturnType<typeof render>, editor: DocxEditorInstance) {
  await placeCaret(editor);
  const root = view.container.querySelector('[data-slot="list.lineSpacing"]')!;
  await act(async () => {
    (root.querySelector('button') as HTMLButtonElement).click();
  });
  await act(async () => {
    root.querySelector<HTMLButtonElement>('[data-slot="paragraph.dialog"]')!.click();
  });
  expect(document.querySelector('[data-docx-dialog="paragraph"]')).not.toBeNull();
}

/** The caret is back in the document, at offset 3, so typing reaches it. */
function expectCaretInDocument(view: ReturnType<typeof render>): void {
  expect(document.activeElement).toBe(pages(view));
  const native = document.getSelection()!;
  expect(pages(view)!.contains(native.anchorNode)).toBe(true);
  expect(native.anchorOffset).toBe(3);
  expect(native.isCollapsed).toBe(true);
}

async function undoFromKeyboard(): Promise<void> {
  await act(async () => {
    const target = document.activeElement!;
    // The editor keymap reads Mod as Ctrl or Cmd by platform; send the one it expects.
    const mac = /Mac|iPhone|iPad/.test(navigator.platform);
    fireEvent.keyDown(target, { key: 'z', code: 'KeyZ', ctrlKey: !mac, metaKey: mac });
  });
}

afterEach(cleanup);

describe('focus after a dialog closes', () => {
  test('OK in the Paragraph dialog returns focus to the document, and undo works', async () => {
    const { view, editor } = mount();
    await settle();
    await openFromMenu(view, editor(), 'Format', 'paragraph.dialog');
    await act(async () => {
      fireEvent.change(field('Before'), { target: { value: '24' } });
    });
    await act(async () => {
      button('OK').click();
    });
    expect(editor().surface!.formatting().spaceBeforePt).toBe(24);
    expect(document.activeElement).toBe(pages(view));
    await undoFromKeyboard();
    expect(editor().surface!.formatting().spaceBeforePt).toBe(12);
  });

  test('Cancel in the Paragraph dialog returns focus to the menu trigger', async () => {
    const { view, editor } = mount();
    await settle();
    const trigger = await openFromMenu(view, editor(), 'Format', 'paragraph.dialog');
    await act(async () => {
      fireEvent.change(field('Before'), { target: { value: '24' } });
    });
    await act(async () => {
      button('Cancel').click();
    });
    await settle();
    expect(editor().surface!.formatting().spaceBeforePt).toBe(12);
    expect(document.activeElement).toBe(trigger);
  });

  test('Cancel over a focused document returns focus and the caret to the document', async () => {
    // The toolbar keeps focus in the document when it opens a dialog.
    let instance: DocxEditorInstance | null = null;
    const tree = (open: boolean) => (
      <DocxEditorRoot
        document={SOURCE}
        onReady={(editor) => {
          instance = editor as DocxEditorInstance;
        }}
      >
        <DocxEditorParagraphDialog open={open} onClose={() => view.rerender(tree(false))} />
        <DocxEditorViewport>
          <DocxEditorContent />
        </DocxEditorViewport>
      </DocxEditorRoot>
    );
    const view = render(tree(false));
    await settle();
    await act(async () => {
      const surface = instance!.surface!;
      const paragraphId = surface.session.paragraphIds()[0]!;
      surface.setSelection({
        anchor: { paragraphId, offset: 3 },
        head: { paragraphId, offset: 3 },
      });
      instance!.focus();
    });
    await act(async () => view.rerender(tree(true)));
    await act(async () => {
      button('Cancel').click();
    });
    expect(document.activeElement).toBe(pages(view));
    // The browser selection is back on the caret, so typing reaches it.
    const native = document.getSelection()!;
    expect(pages(view)!.contains(native.anchorNode)).toBe(true);
    expect(native.anchorOffset).toBe(3);
  });

  test('Enter from the line-spacing menu applies and returns focus to the document', async () => {
    const { view, editor } = mount('toolbar');
    await settle();
    await openFromLineSpacing(view, editor());
    await act(async () => {
      fireEvent.change(field('Before'), { target: { value: '24' } });
    });
    await act(async () => {
      fireEvent.keyDown(field('Before'), { key: 'Enter' });
    });
    expect(document.querySelector('[data-docx-dialog="paragraph"]')).toBeNull();
    expect(editor().surface!.formatting().spaceBeforePt).toBe(24);
    expectCaretInDocument(view);
    await undoFromKeyboard();
    expect(editor().surface!.formatting().spaceBeforePt).toBe(12);
  });

  test('Cancel from the line-spacing menu returns focus and the caret to the document', async () => {
    const { view, editor } = mount('toolbar');
    await settle();
    await openFromLineSpacing(view, editor());
    await act(async () => {
      fireEvent.change(field('Before'), { target: { value: '24' } });
    });
    await act(async () => {
      button('Cancel').click();
    });
    await settle();
    expect(editor().surface!.formatting().spaceBeforePt).toBe(12);
    expectCaretInDocument(view);
  });

  test('apply() from a custom dialog layout returns focus to the document', async () => {
    let instance: DocxEditorInstance | null = null;
    function CustomBody() {
      const dialog = useParagraphDialog();
      return (
        <>
          <input
            aria-label="Custom before"
            value={String(dialog.values.spaceBefore ?? '')}
            onChange={(event) => dialog.setValue('spaceBefore', Number(event.target.value))}
          />
          <button type="button" onClick={() => dialog.apply()}>
            Save
          </button>
        </>
      );
    }
    const tree = (open: boolean) => (
      <DocxEditorRoot
        document={SOURCE}
        onReady={(editor) => {
          instance = editor as DocxEditorInstance;
        }}
      >
        <DocxEditorParagraphDialog open={open} onClose={() => view.rerender(tree(false))}>
          <CustomBody />
        </DocxEditorParagraphDialog>
        <DocxEditorViewport>
          <DocxEditorContent />
        </DocxEditorViewport>
      </DocxEditorRoot>
    );
    const view = render(tree(false));
    await settle();
    await placeCaret(instance!);
    await act(async () => view.rerender(tree(true)));
    await act(async () => {
      fireEvent.change(field('Custom before'), { target: { value: '24' } });
    });
    await act(async () => {
      button('Save').click();
    });
    expect(instance!.surface!.formatting().spaceBeforePt).toBe(24);
    expectCaretInDocument(view);
  });

  test('Apply in Page Setup returns focus to the document, and undo works', async () => {
    const { view, editor } = mount();
    await settle();
    await openFromMenu(view, editor(), 'File', 'file.pageSetup');
    await act(async () => {
      fireEvent.change(field('Top'), { target: { value: '2' } });
    });
    await act(async () => {
      (document.querySelector('[data-docx-part="apply"]') as HTMLButtonElement).click();
    });
    expect(editor().getPageSetup()!.marginsTwips.top).toBe(2880);
    expect(document.activeElement).toBe(pages(view));
    await undoFromKeyboard();
    expect(editor().getPageSetup()!.marginsTwips.top).toBe(1440);
  });
});
