import './dom-setup.ts';

import { afterEach, describe, expect, test } from 'bun:test';
import { createApp, h } from 'vue';
import type { Editor } from '@docx-editor.dev/core/contracts/editor';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport';
import { DocxEditorContent } from '../src/editor/DocxEditorContent';
import { DocxEditorContextMenu } from '../src/editor/contextmenu/index.ts';
import { flush, SOURCE, docx } from './helpers/fixtures.ts';

const t = (key: string): string => key;

function mountMenu(source = SOURCE) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const ready: DocxEditorInstance[] = [];
  const app = createApp({
    render: () =>
      h(
        DocxEditorRoot,
        {
          document: source,
          onReady: (editor: Editor) => {
            ready.push(editor as DocxEditorInstance);
          },
        },
        {
          default: () =>
            h(DocxEditorViewport, null, {
              default: () => [h(DocxEditorContent), h(DocxEditorContextMenu, { t })],
            }),
        }
      ),
  });
  app.mount(container);
  return {
    container,
    editor: () => ready.at(-1)!,
    unmount: () => {
      app.unmount();
      container.remove();
    },
  };
}

function panel(container: HTMLElement): HTMLElement | null {
  return container.querySelector('.docx-contextmenu');
}

function rows(container: HTMLElement): HTMLElement[] {
  const open = panel(container);
  return open
    ? [
        ...open.querySelectorAll<HTMLElement>(
          '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]'
        ),
      ]
    : [];
}

async function openMenu(container: HTMLElement): Promise<void> {
  const scroller = container.querySelector('.docx-editor__scroll-container');
  if (!scroller) throw new Error('no scroll container');
  scroller.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 120,
      clientY: 140,
      button: 2,
    })
  );
  await flush();
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('DocxEditorContextMenu', () => {
  test('right-click opens the panel on the first open', async () => {
    const mounted = mountMenu();
    try {
      await flush();
      expect(mounted.editor().surface).toBeTruthy();
      expect(panel(mounted.container)).toBeNull();
      await openMenu(mounted.container);
      expect(panel(mounted.container)?.style.left).toBe('120px');
      expect(panel(mounted.container)?.style.top).toBe('140px');
    } finally {
      mounted.unmount();
    }
  });

  test('editor state changes keep the one contextmenu listener', async () => {
    const mounted = mountMenu();
    try {
      await flush();
      const scroller = mounted.container.querySelector<HTMLElement>(
        '.docx-editor__scroll-container'
      )!;
      const added: string[] = [];
      const removed: string[] = [];
      const add = scroller.addEventListener.bind(scroller);
      const remove = scroller.removeEventListener.bind(scroller);
      scroller.addEventListener = ((type: string, ...rest: [never, never?]) => {
        added.push(type);
        return add(type, ...rest);
      }) as typeof scroller.addEventListener;
      scroller.removeEventListener = ((type: string, ...rest: [never, never?]) => {
        removed.push(type);
        return remove(type, ...rest);
      }) as typeof scroller.removeEventListener;
      const editor = mounted.editor();
      editor.setZoom(1.25);
      await flush();
      editor.setZoom(1.5);
      await flush();
      expect(added.filter((type) => type === 'contextmenu')).toEqual([]);
      expect(removed.filter((type) => type === 'contextmenu')).toEqual([]);
      await openMenu(mounted.container);
      expect(panel(mounted.container)).not.toBeNull();
    } finally {
      mounted.unmount();
    }
  });

  test('the default set is the packaged rows; Add comment needs a review rail', async () => {
    const mounted = mountMenu();
    try {
      await flush();
      await openMenu(mounted.container);
      expect(rows(mounted.container).map((row) => row.dataset.slot)).toEqual([
        'edit.cut',
        'edit.copy',
        'edit.paste',
        'edit.pasteWithoutFormatting',
        'format.copyFormatting',
        'format.pasteFormatting',
        'paragraph.dialog',
        'edit.delete',
        'edit.selectAll',
        'text.link',
        'insert.pageBreak',
      ]);
    } finally {
      mounted.unmount();
    }
  });

  test('without a review rail there is no Add comment row', async () => {
    const mounted = mountMenu();
    try {
      await flush();
      await openMenu(mounted.container);
      expect(mounted.container.querySelector('[data-slot="review.addComment"]')).toBeNull();
    } finally {
      mounted.unmount();
    }
  });

  test('Paste closes the panel before the clipboard read settles', async () => {
    let resolveRead: (text: string) => void = () => {};
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      value: { readText: () => new Promise<string>((resolve) => (resolveRead = resolve)) },
      configurable: true,
    });
    const mounted = mountMenu();
    try {
      await flush();
      const surface = mounted.editor().surface!;
      const paragraphId = surface.session.paragraphIds()[0]!;
      surface.setSelection({
        anchor: { paragraphId, offset: 0 },
        head: { paragraphId, offset: 0 },
      });
      await openMenu(mounted.container);
      mounted.container.querySelector<HTMLElement>('[data-slot="edit.paste"]')!.click();
      await flush();
      // The read waits on the permission prompt; the menu must not wait with it.
      expect(panel(mounted.container)).toBeNull();

      resolveRead('pasted ');
      await flush();
      surface.setSelection({
        anchor: { paragraphId, offset: 0 },
        head: { paragraphId, offset: 18 },
      });
      expect(mounted.editor().query({ type: 'selectedText' })).toBe('pasted hello world');
    } finally {
      mounted.unmount();
    }
  });

  test('a refused read disables Paste with the reason on the next open', async () => {
    // A new window focus period: an earlier file's copy is not the clipboard content.
    window.dispatchEvent(new Event('blur'));
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      value: { readText: () => Promise.reject(new Error('Read permission denied.')) },
      configurable: true,
    });
    const mounted = mountMenu();
    try {
      await flush();
      await openMenu(mounted.container);
      mounted.container.querySelector<HTMLElement>('[data-slot="edit.paste"]')!.click();
      await flush();
      expect(panel(mounted.container)).toBeNull();

      await openMenu(mounted.container);
      const row = mounted.container.querySelector<HTMLElement>('[data-slot="edit.paste"]')!;
      expect(row.getAttribute('aria-disabled')).toBe('true');
      expect(row.getAttribute('title')).toBe('Read permission denied.');
      // WAI-ARIA 1.2: `aria-labelledby` names the row by its label (and shortcut), so the
      // screen-reader copy of the reason in the row content is the description only.
      const textOf = (ids: string | null) =>
        (ids ?? '')
          .split(' ')
          .filter(Boolean)
          .map((id) => document.getElementById(id)?.textContent ?? '')
          .join(' ');
      const name = textOf(row.getAttribute('aria-labelledby'));
      expect(name.startsWith(row.querySelector('.docx-menubar__item-label')!.textContent!)).toBe(
        true
      );
      expect(name).not.toContain('Read permission denied.');
      expect(textOf(row.getAttribute('aria-describedby'))).toBe('Read permission denied.');
    } finally {
      mounted.unmount();
    }
  });
});

test('Vue field context action opens and saves the shared options dialog', async () => {
  const host = mountMenu(
    docx(
      '<w:p><w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:textInput><w:default w:val="Sample"/></w:textInput></w:ffData></w:fldChar></w:r><w:r><w:instrText> FORMTEXT </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Sample</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
    )
  );
  try {
    await flush();
    const field = host.container.querySelector<HTMLElement>('[data-field-atom="form"]')!;
    field.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, button: 2, clientX: 30, clientY: 30 })
    );
    await flush();
    const action = host.container.querySelector<HTMLElement>('[data-slot="field.edit"]')!;
    expect(action).not.toBeNull();
    action.click();
    await flush();
    const dialog = host.container.querySelector('dialog')!;
    expect(dialog).not.toBeNull();
    const [type, format] = dialog.querySelectorAll('select');
    const [text, max, enabled] = dialog.querySelectorAll('input');
    type!.value = 'regular';
    type!.dispatchEvent(new Event('change'));
    text!.value = 'hello';
    text!.dispatchEvent(new Event('input', { bubbles: true }));
    max!.value = '5';
    max!.dispatchEvent(new Event('input', { bubbles: true }));
    format!.value = 'Uppercase';
    format!.dispatchEvent(new Event('change', { bubbles: true }));
    enabled!.checked = false;
    enabled!.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();

    dialog.querySelectorAll('button')[1]!.click();
    await flush();
    expect(host.container.querySelector('dialog')).toBeNull();
    expect(host.container.querySelector('[data-field-atom="form"]')?.textContent).toBe('HELLO');
  } finally {
    host.unmount();
  }
});

test('Vue TOC context rows include Remove, and selecting it removes the TOC', async () => {
  const host = mountMenu(
    docx(
      '<w:p><w:r><w:t>Before</w:t></w:r></w:p>' +
        '<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:instrText> TOC \\o "1-1" \\h </w:instrText><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Old entry</w:t></w:r></w:p>' +
        '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
        '<w:p><w:r><w:t>After</w:t></w:r></w:p>'
    )
  );
  try {
    await flush();
    const row = host.container.querySelector<HTMLElement>('[data-docx-read-only]')!;
    row.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: 30,
        clientY: 30,
      })
    );
    await flush();
    const slots = rows(host.container).map((item) => item.dataset.slot);
    expect(slots.slice(-3)).toEqual(['toc.refresh', 'toc.refreshPageNumbers', 'toc.remove']);
    const remove = host.container.querySelector<HTMLElement>('[data-slot="toc.remove"]')!;
    expect(remove.textContent).toContain('toc.remove');
    expect(remove.querySelector('svg')).not.toBeNull();
    remove.click();
    await flush();
    expect(panel(host.container)).toBeNull();
    expect(host.container.querySelector('[data-docx-read-only]')).toBeNull();
    expect(host.editor().surface!.session.bodyText()).toBe('Before\nAfter');
  } finally {
    host.unmount();
  }
});

describe('Insert page break row (Vue)', () => {
  test('writes a page break at the caret, closes, and undoes in one step', async () => {
    const mounted = mountMenu();
    try {
      await flush();
      const editor = mounted.editor();
      const paragraphId = editor.surface!.session.paragraphIds()[0]!;
      editor.surface!.setSelection({
        anchor: { paragraphId, offset: 2 },
        head: { paragraphId, offset: 2 },
      });
      await openMenu(mounted.container);
      const row = panel(mounted.container)!.querySelector<HTMLElement>(
        '[data-slot="insert.pageBreak"]'
      )!;
      expect(row.textContent).toContain('contextMenu.insertPageBreak');
      expect(row.getAttribute('aria-disabled')).not.toBe('true');
      row.click();
      await flush();
      expect(panel(mounted.container)).toBeNull();
      // The break goes in a paragraph of its own, between the text before and after the caret.
      expect(editor.surface!.session.paragraphIds().length).toBe(3);
      editor.exec({ type: 'undo' });
      await flush();
      expect(editor.surface!.session.paragraphIds().length).toBe(1);
    } finally {
      mounted.unmount();
    }
  });

  test('a host hides the row in place', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const app = createApp({
      render: () =>
        h(
          DocxEditorRoot,
          { document: SOURCE },
          {
            default: () =>
              h(DocxEditorViewport, null, {
                default: () => [
                  h(DocxEditorContent),
                  h(
                    DocxEditorContextMenu,
                    { t },
                    { default: () => [h(DocxEditorContextMenu.InsertPageBreak, { hidden: true })] }
                  ),
                ],
              }),
          }
        ),
    });
    app.mount(container);
    try {
      await flush();
      await openMenu(container);
      expect(rows(container).map((row) => row.dataset.slot)).not.toContain('insert.pageBreak');
      expect(rows(container).map((row) => row.dataset.slot)).toContain('edit.cut');
    } finally {
      app.unmount();
      container.remove();
    }
  });
});
