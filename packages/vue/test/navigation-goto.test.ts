// The Vue twin of `packages/react/test/navigation-goto.test.tsx`: Ctrl+G and the `openGoTo`
// command open the Go to tab, the name box filters and moves through the bookmarks, Enter
// jumps and hands focus to the document, an unknown name says so in the pane, the list follows
// the document, and read-only documents jump too.

import './dom-setup.ts';
import { checked, observeCaller } from '../../../scripts/bench/action-evidence.ts';

import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { h, nextTick } from 'vue';
import { zipSync, strToU8 } from 'fflate';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorNavigation } from '../src/editor/navigation';
import { flush, mountEditorTree, type MountedEditor } from './helpers/mount';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

const mark = (id: number, name: string, text: string) =>
  `<w:bookmarkStart w:id="${id}" w:name="${name}"/><w:r><w:t>${text}</w:t></w:r>` +
  `<w:bookmarkEnd w:id="${id}"/>`;

const docx = (body: string) =>
  zipSync({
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
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });

const SOURCE = docx(
  `<w:p>${mark(1, 'Intro', 'Opening')}</w:p>` +
    `<w:p>${mark(2, 'Section10', 'Tenth')}</w:p>` +
    `<w:p>${mark(3, 'Section2', 'Second')}</w:p>` +
    `<w:p>${mark(4, '_Toc1', 'Contents')}</w:p>`
);
const NO_BOOKMARKS = docx('<w:p><w:r><w:t>Plain</w:t></w:r></w:p>');

const mounted: MountedEditor[] = [];
afterEach(() => {
  for (const view of mounted.splice(0)) view.unmount();
});

function mountPane(
  props: Record<string, unknown> = {},
  rootProps: Record<string, unknown> = {},
  source: Uint8Array = SOURCE
) {
  const view = mountEditorTree(
    () => [],
    source,
    () => [h(DocxEditorNavigation, props)],
    undefined,
    rootProps
  );
  mounted.push(view);
  return view;
}

const q = (root: ParentNode, selector: string) => root.querySelector(selector) as HTMLElement;
const nameBox = (root: ParentNode) =>
  q(root, '[data-docx-nav-panel="goto"] input[role="combobox"]') as HTMLInputElement;
const rowNames = (root: ParentNode) =>
  [
    ...root.querySelectorAll('[data-docx-nav-panel="goto"] [role="option"] .docx-nav__result-text'),
  ].map((node) => node.textContent);
const message = (root: ParentNode) =>
  q(root, '[data-docx-nav-panel="goto"] [role="status"]').textContent;

async function ctrlG(target: Element) {
  const event = new KeyboardEvent('keydown', {
    key: 'g',
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  await flush();
  return event;
}

async function type(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await nextTick();
}

async function key(input: HTMLInputElement, name: string) {
  input.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
  await nextTick();
}

const selectedText = (editor: DocxEditorInstance) => {
  const { anchor, head } = editor.surface!.state().selection;
  const paragraphs = editor.surface!.session.paragraphIds();
  return `${paragraphs.indexOf(anchor.paragraphId)}:${anchor.offset}-${head.offset}`;
};

describe('Go to bookmark in the navigation pane (Vue)', () => {
  // The pane lists visible w:bookmarkStart (CT_Bookmark, ECMA-376 Part 1
  // §17.13.6.2) paired with w:bookmarkEnd (CT_MarkupRange, §17.13.6.1).
  test('Go To read limits across opening, selection changes, and closing', async () => {
    const { container, editor } = mountPane({}, { fonts: [] });
    const settle = async () => {
      await nextTick();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await nextTick();
    };
    await settle();
    const surface = editor().surface!;
    const ids = surface.session.paragraphIds();
    const move = async (index: number) => {
      const caret = { paragraphId: ids[index]!, offset: 1 };
      surface.setSelection({ anchor: caret, head: caret });
      await settle();
      expect(surface.state().selection.head).toMatchObject(caret);
    };
    const list = surface.bookmarkEditing.list;
    const reads = spyOn(surface.bookmarkEditing, 'list').mockImplementation(() => {
      observeCaller('query:bookmarks');
      return list();
    });
    try {
      await move(1);
      expect(reads).not.toHaveBeenCalled();
      expect(editor().exec({ type: 'openGoTo' })).toEqual({ ok: true, changed: false });
      await settle();
      expect(rowNames(container)).toEqual(['Intro', 'Section2', 'Section10']);
      expect(reads).toHaveBeenCalledTimes(1);
      reads.mockClear();
      await move(2);
      expect(reads).toHaveBeenCalledTimes(1);
      await key(nameBox(container), 'Escape');
      await settle();
      expect(q(container, '.docx-nav').getAttribute('data-open')).toBe('false');
      reads.mockClear();
      await move(0);
      expect(reads).not.toHaveBeenCalled();
      const pages = q(container, '.docx-pages');
      pages.focus();
      expect((await ctrlG(pages)).defaultPrevented).toBe(true);
      await settle();
      expect(rowNames(container)).toEqual(['Intro', 'Section2', 'Section10']);
      expect(reads).toHaveBeenCalledTimes(1);
      checked('goto-vue', ['command:openGoTo', 'key:edit:Ctrl+g:onRequestGoTo']);
    } finally {
      reads.mockRestore();
    }
  });

  test('Ctrl+G opens the pane on Go to with the name box focused', async () => {
    const view = mountPane();
    await flush();
    // From the document itself: the engine keymap sends openGoTo to the pane.
    const pages = q(view.container, '.docx-pages');
    pages.focus();
    expect((await ctrlG(pages)).defaultPrevented).toBe(true);
    expect(q(view.container, '.docx-nav').getAttribute('data-open')).toBe('true');
    expect(q(view.container, '[data-docx-nav-tab="goto"]').getAttribute('aria-selected')).toBe(
      'true'
    );
    expect(q(view.container, '[data-docx-nav-tab="goto"]').getAttribute('title')).toBe(
      'Go to a bookmark (Ctrl+G)'
    );
    expect(document.activeElement).toBe(nameBox(view.container));
  });

  test('the openGoTo command opens the tab, and a pane without the shortcut leaves Ctrl+G', async () => {
    const view = mountPane({ goToShortcut: false });
    await flush();
    // Neither the pages (the engine keymap) nor the rest of the editor take the chord.
    expect((await ctrlG(q(view.container, '.docx-pages'))).defaultPrevented).toBe(false);
    const scroller = q(view.container, '.docx-editor__scroll-container');
    expect((await ctrlG(scroller)).defaultPrevented).toBe(false);
    expect(q(view.container, '.docx-nav').getAttribute('data-open')).toBe('false');
    // Opened closed, the tab reads the bookmarks once it is on screen.
    expect(view.editor().exec({ type: 'openGoTo' })).toEqual({ ok: true, changed: false });
    await flush();
    expect(q(view.container, '[data-docx-nav-tab="goto"]').getAttribute('aria-selected')).toBe(
      'true'
    );
    expect(document.activeElement).toBe(nameBox(view.container));
    expect(rowNames(view.container)).toEqual(['Intro', 'Section2', 'Section10']);
  });

  test('lists visible bookmarks by name, numbers in order; hidden ones on request', async () => {
    const view = mountPane({ defaultOpen: true, defaultTab: 'goto' });
    await flush();
    expect(rowNames(view.container)).toEqual(['Intro', 'Section2', 'Section10']);
    q(view.container, '[data-docx-nav-panel="goto"] input[type="checkbox"]').click();
    await nextTick();
    expect(rowNames(view.container)).toEqual(['_Toc1', 'Intro', 'Section2', 'Section10']);
  });

  test('typing filters, the arrow keys move, and Enter jumps and hands focus back', async () => {
    const view = mountPane({ defaultOpen: true, defaultTab: 'goto' });
    await flush();
    const input = nameBox(view.container);
    input.focus();
    await type(input, 'sec');
    expect(rowNames(view.container)).toEqual(['Section2', 'Section10']);
    await key(input, 'ArrowDown');
    await key(input, 'ArrowDown');
    const active = input.getAttribute('aria-activedescendant')!;
    expect(
      view.container.querySelector(`[id="${active}"] .docx-nav__result-text`)?.textContent
    ).toBe('Section10');
    await key(input, 'Enter');
    await flush();
    expect(selectedText(view.editor())).toBe('1:0-5');
    expect(document.activeElement?.closest('.docx-pages')).not.toBeNull();
  });

  test('an unknown name says so in the pane and moves nothing', async () => {
    const view = mountPane({ defaultOpen: true, defaultTab: 'goto' });
    await flush();
    const before = selectedText(view.editor());
    const input = nameBox(view.container);
    await type(input, 'Nowhere');
    expect(message(view.container)).toBe('No bookmarks match.');
    await key(input, 'Enter');
    expect(message(view.container)).toBe('No bookmark is named “Nowhere”.');
    expect(selectedText(view.editor())).toBe(before);
  });

  test('follows the document: a new bookmark appears, a deleted one goes', async () => {
    const view = mountPane({ defaultOpen: true, defaultTab: 'goto' });
    await flush();
    const editor = view.editor();
    const paragraphId = editor.surface!.session.paragraphIds()[0]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 0 },
      head: { paragraphId, offset: 4 },
    });
    editor.exec({ type: 'insertBookmark', name: 'Added' });
    editor.exec({ type: 'deleteBookmark', name: 'Intro' });
    await flush();
    expect(rowNames(view.container)).toEqual(['Added', 'Section2', 'Section10']);
  });

  test('jumps in a read-only document', async () => {
    const view = mountPane({ defaultOpen: true, defaultTab: 'goto' }, { mode: 'view' });
    await flush();
    const input = nameBox(view.container);
    await type(input, 'section2');
    await key(input, 'Enter');
    expect(selectedText(view.editor())).toBe('2:0-6');
  });

  test('the highlight follows its bookmark when the rows move, and Home and End jump', async () => {
    const view = mountPane({ defaultOpen: true, defaultTab: 'goto' });
    await flush();
    const input = nameBox(view.container);
    await key(input, 'ArrowDown');
    await key(input, 'ArrowDown');
    const highlighted = () =>
      view.container.querySelector(
        `[id="${input.getAttribute('aria-activedescendant')}"] .docx-nav__result-text`
      )?.textContent;
    expect(highlighted()).toBe('Section2');
    const editor = view.editor();
    const paragraphId = editor.surface!.session.paragraphIds()[0]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 0 },
      head: { paragraphId, offset: 2 },
    });
    editor.exec({ type: 'insertBookmark', name: 'Above' });
    await flush();
    expect(rowNames(view.container)).toEqual(['Above', 'Intro', 'Section2', 'Section10']);
    expect(highlighted()).toBe('Section2');
    await key(input, 'End');
    expect(highlighted()).toBe('Section10');
    await key(input, 'Home');
    expect(highlighted()).toBe('Above');
  });

  test('Enter with nothing typed asks for a name', async () => {
    const view = mountPane({ defaultOpen: true, defaultTab: 'goto' });
    await flush();
    const input = nameBox(view.container);
    await key(input, 'Enter');
    expect(message(view.container)).toBe('Type a bookmark name, or pick one from the list.');
    await type(input, 'zzz');
    expect(input.getAttribute('aria-controls')).toBeNull();
  });

  test('Escape clears the search first, then closes the pane', async () => {
    const view = mountPane({ defaultOpen: true, defaultTab: 'goto' });
    await flush();
    const input = nameBox(view.container);
    input.focus();
    await type(input, 'sec');
    await key(input, 'Escape');
    expect(input.value).toBe('');
    expect(rowNames(view.container)).toEqual(['Intro', 'Section2', 'Section10']);
    expect(q(view.container, '.docx-nav').getAttribute('data-open')).toBe('true');
    await key(input, 'Escape');
    expect(q(view.container, '.docx-nav').getAttribute('data-open')).toBe('false');
  });

  test('labels the list with its count, marks the match, and groups by place', async () => {
    const view = mountPane({ defaultOpen: true, defaultTab: 'goto' });
    await flush();
    expect(q(view.container, '.docx-nav__goto-heading').textContent).toBe('Bookmarks3');
    const input = nameBox(view.container);
    await type(input, 'sec');
    expect(q(view.container, '.docx-nav__goto-heading').textContent).toBe('Bookmarks2 of 3');
    const matches = [...view.container.querySelectorAll('.docx-nav__goto-match')];
    expect(matches.map((node) => node.textContent)).toEqual(['Sec', 'Sec']);
    expect(view.container.querySelector('.docx-nav__goto-enter')).toBeNull();
    await key(input, 'ArrowDown');
    expect(view.container.querySelector('.docx-nav__goto-enter')).not.toBeNull();
    (view.container.querySelectorAll('.docx-nav__segment-input')[1] as HTMLElement).click();
    await nextTick();
    const groups = [...view.container.querySelectorAll('[role="listbox"] [role="group"]')];
    expect(
      groups.map((group) => group.querySelector('.docx-nav__goto-group-label')?.textContent)
    ).toEqual(['Main text']);
  });

  test('a host Go To UI with its shortcut off keeps Ctrl+G from the pane and chrome too', async () => {
    const view = mountPane({ defaultOpen: true, defaultTab: 'find' });
    await flush();
    let opened = 0;
    view.editor().setGoToChrome({ onRequest: () => (opened += 1), shortcut: false });
    expect((await ctrlG(q(view.container, '.docx-nav'))).defaultPrevented).toBe(false);
    const scroller = q(view.container, '.docx-editor__scroll-container');
    expect((await ctrlG(scroller)).defaultPrevented).toBe(false);
    expect(opened).toBe(0);
    expect(q(view.container, '[data-docx-nav-tab="goto"]').getAttribute('aria-selected')).toBe(
      'false'
    );
  });

  test('a document without bookmarks explains how to add one', async () => {
    const view = mountPane({ defaultOpen: true, defaultTab: 'goto' }, {}, NO_BOOKMARKS);
    await flush();
    expect(q(view.container, '.docx-nav__goto-empty-title').textContent).toBe(
      'This document has no bookmarks.'
    );
    expect(q(view.container, '.docx-nav__goto-add').textContent).toBe('Add a bookmark…');
    expect(view.container.querySelector('[role="listbox"]')).toBeNull();
  });
});
