/* eslint-disable react-hooks/rules-of-hooks -- Vue composables in defineComponent setup */

import './dom-setup.ts';
import { editorInstanceScope } from '@docx-editor.dev/core/editor';

import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { createApp, createSSRApp, h, nextTick, ref } from 'vue';
import { renderToString } from 'vue/server-renderer';
import type { Editor } from '@docx-editor.dev/core/contracts/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport';
import { DocxEditorContent } from '../src/editor/DocxEditorContent';
import { DocxEditorNotePreview, DocxEditorNotesChrome } from '../src/editor/DocxEditorNotes';
import { DocxEditorNavigation } from '../src/editor/navigation/DocxEditorNavigation';
import { DocxEditorToolbar, ToolbarAction, ToolbarSeparator } from '../src/editor/toolbar';
import {
  useDocxSource,
  type DocxSource,
  type UseDocxSourceOptions,
} from '../src/editor/useDocxSource';
import { mergeHostClass } from '../src/lib/mergeHostClass';
import { useStableDocxId } from '../src/lib/stable-id';
import { SOURCE, flush } from './helpers/fixtures';
import { mountEditorTree } from './helpers/mount';

/** Global stubs a test installs, undone after it so later files see the real ones. */
const cleanupsAfterTest: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanupsAfterTest.splice(0)) cleanup();
  document.body.innerHTML = '';
});

describe('mergeHostClass', () => {
  test('keeps required classes and appends host class and className', () => {
    expect(mergeHostClass('required', 'host', 'legacy')).toBe('required host legacy');
    expect(mergeHostClass('required', undefined, 'legacy')).toBe('required legacy');
    expect(mergeHostClass('required')).toBe('required');
  });
});

describe('paired host class props', () => {
  test('Viewport and Content preserve load-bearing classes', async () => {
    const view = mountEditorTree(
      () => h(DocxEditorViewport, { class: 'host-viewport' }),
      SOURCE,
      () => h(DocxEditorContent, { className: 'host-content' })
    );
    await flush();
    const viewport = view.container.querySelector('[data-testid="docx-editor-scroll"]')!;
    const content = [
      ...view.container.querySelectorAll('.docx-content-mount > .docx-paginated-surface'),
    ].find((node) => node.className.includes('host-content'));
    expect(viewport.className).toContain('docx-editor__scroll-container');
    expect(viewport.className).toContain('host-viewport');
    expect(content?.className).toContain('docx-paginated-surface');
    expect(content?.className).toContain('host-content');
    view.unmount();
  });

  test('toolbar parts merge custom classes', async () => {
    const view = mountEditorTree(() =>
      h(DocxEditorToolbar, null, {
        default: () => [
          h(DocxEditorToolbar.Bold, { className: 'custom-bold' }),
          h(ToolbarAction, { label: 'Action', className: 'custom-action' }),
          h(ToolbarSeparator, { className: 'custom-separator' }),
        ],
      })
    );
    await flush();
    const bold = view.container.querySelector('[data-slot="text.bold"]')!;
    const action = view.container.querySelector('[aria-label="Action"]')!;
    const separator = view.container.querySelector('.custom-separator')!;
    expect(bold.className).toContain('docx-toolbar__button');
    expect(bold.className).toContain('custom-bold');
    expect(action.className).toContain('docx-toolbar__button');
    expect(action.className).toContain('custom-action');
    expect(separator.className).toContain('docx-toolbar__separator');
    expect(separator.className).toContain('custom-separator');
    view.unmount();
  });
});

describe('toolbar context reactivity', () => {
  test('updates labels and onSave when props change', async () => {
    const onSaveCalls: number[] = [];
    const tProp = ref<(key: string) => string>((key) => `X:${key}`);
    const onSaveProp = ref<(() => void) | undefined>(() => onSaveCalls.push(1));
    const container = document.createElement('div');
    document.body.appendChild(container);
    const app = createApp({
      setup() {
        return () =>
          h(
            DocxEditorRoot,
            { document: SOURCE },
            {
              default: () =>
                h(
                  DocxEditorToolbar,
                  { t: tProp.value, onSave: onSaveProp.value },
                  { default: () => h(DocxEditorToolbar.Save) }
                ),
            }
          );
      },
    });
    app.mount(container);
    await flush();
    const save = () => container.querySelector('[data-slot="file.save"]') as HTMLButtonElement;
    expect(save().disabled).toBe(false);
    save().click();
    expect(onSaveCalls).toEqual([1]);
    onSaveProp.value = undefined;
    await nextTick();
    expect(save().disabled).toBe(true);
    tProp.value = (key) => `Y:${key}`;
    await nextTick();
    expect(save().getAttribute('aria-label')).toBe('Y:toolbar.saveShortcut');
    app.unmount();
    container.remove();
  });
});

describe('controlled navigation props', () => {
  test('reports open changes without moving itself when controlled', async () => {
    const seen: boolean[] = [];
    const container = document.createElement('div');
    document.body.appendChild(container);
    const app = createApp({
      render: () =>
        h(
          DocxEditorRoot,
          { document: SOURCE },
          {
            default: () =>
              h(DocxEditorNavigation, {
                open: false,
                onOpenChange: (next: boolean) => seen.push(next),
              }),
          }
        ),
    });
    app.mount(container);
    await flush();
    const nav = container.querySelector('.docx-nav')!;
    expect(nav.getAttribute('data-open')).toBe('false');
    (container.querySelector('.docx-nav__toggle') as HTMLButtonElement).click();
    expect(seen).toEqual([true]);
    expect(nav.getAttribute('data-open')).toBe('false');
    app.unmount();
    container.remove();
  });

  test('honours controlled tab prop', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const tab = ref<'headings' | 'find' | 'goto'>('headings');
    const app = createApp({
      setup() {
        return () =>
          h(
            DocxEditorRoot,
            { document: SOURCE },
            {
              default: () =>
                h(DocxEditorNavigation, {
                  open: true,
                  tab: tab.value,
                  onTabChange: (next: 'headings' | 'find' | 'goto') => {
                    tab.value = next;
                  },
                }),
            }
          );
      },
    });
    app.mount(container);
    await flush();
    const findTab = container.querySelector('#docx-nav-tab-find') as HTMLButtonElement;
    findTab.click();
    await nextTick();
    expect(tab.value).toBe('find');
    expect(findTab.getAttribute('aria-selected')).toBe('true');
    expect(
      (container.querySelector('#docx-nav-tab-headings') as HTMLButtonElement).getAttribute(
        'aria-selected'
      )
    ).toBe('false');
    app.unmount();
    container.remove();
  });

  test('the find input is focused when the find tab is shown', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const app = createApp({
      render: () =>
        h(
          DocxEditorRoot,
          { document: SOURCE },
          {
            default: () =>
              h(DocxEditorNavigation, {
                open: true,
                tab: 'find',
              }),
          }
        ),
    });
    app.mount(container);
    await flush();
    expect(document.activeElement).toBe(
      container.querySelector('#docx-nav-panel-find .docx-nav__search-input')
    );
    app.unmount();
    container.remove();
  });

  test('switching to the find tab focuses the query input', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const app = createApp({
      render: () =>
        h(
          DocxEditorRoot,
          { document: SOURCE },
          {
            default: () => h(DocxEditorNavigation, { open: true }),
          }
        ),
    });
    app.mount(container);
    await flush();
    const input = container.querySelector('#docx-nav-panel-find .docx-nav__search-input');
    expect(document.activeElement).not.toBe(input);
    (container.querySelector('#docx-nav-tab-find') as HTMLButtonElement).click();
    await flush();
    expect(document.activeElement).toBe(input);
    app.unmount();
    container.remove();
  });
});

describe('useDocxSource stale clearing', () => {
  test('clears bytes without discarding app fonts when source becomes null', async () => {
    const source = ref<DocxSource | null>(SOURCE);
    let result: ReturnType<typeof useDocxSource> | null = null;
    const app = createApp({
      setup() {
        result = useDocxSource(source, {
          fonts: { sources: [] },
        });
        return () => null;
      },
    });
    app.mount(document.createElement('div'));
    await flush();
    expect(result!.document.value).toEqual(SOURCE);
    source.value = null;
    await flush();
    expect(result!.document.value).toBeUndefined();
    expect(result!.fonts.value).toBeDefined();
    expect(result!.error.value).toBeNull();
    app.unmount();
  });

  test('clears bytes on fetch failure', async () => {
    const realFetch = globalThis.fetch;
    cleanupsAfterTest.push(() => {
      globalThis.fetch = realFetch;
    });
    globalThis.fetch = mock(() =>
      Promise.resolve(new Response(null, { status: 404, statusText: 'missing' }))
    ) as unknown as typeof fetch;
    const source = ref<DocxSource>('/missing.docx');
    let result: ReturnType<typeof useDocxSource> | null = null;
    const app = createApp({
      setup() {
        result = useDocxSource(source);
        return () => null;
      },
    });
    app.mount(document.createElement('div'));
    await flush();
    expect(result!.document.value).toBeUndefined();
    expect(result!.error.value).not.toBeNull();
    app.unmount();
  });

  test('clears fonts when the font option is removed', async () => {
    const options = ref<UseDocxSourceOptions>({ fonts: { sources: [] } });
    let result: ReturnType<typeof useDocxSource> | null = null;
    const app = createApp({
      setup() {
        result = useDocxSource(SOURCE, options);
        return () => null;
      },
    });
    app.mount(document.createElement('div'));
    await flush();
    expect(result!.fonts.value).toBeDefined();
    options.value = {};
    await flush();
    expect(result!.fonts.value).toBeUndefined();
    app.unmount();
  });
});

const pagesOf = (element: HTMLElement): HTMLElement =>
  element.closest<HTMLElement>('.docx-pages') ?? element;

/** A mouse double click as the browser sends it, with `gapMs` between the two presses. */
function mouseDoubleClick(targets: readonly [HTMLElement, HTMLElement], gapMs: number): void {
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  try {
    for (const [index, target] of targets.entries()) {
      if (index > 0) now += gapMs;
      const pointer = { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' };
      target.dispatchEvent(new PointerEvent('pointerdown', pointer));
      target.dispatchEvent(new PointerEvent('pointerup', pointer));
      // The engine captures the pointer on a press, so the clicks go to the pages layer.
      pagesOf(target).dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, detail: index + 1 })
      );
    }
    pagesOf(targets[1]).dispatchEvent(
      new MouseEvent('dblclick', { bubbles: true, cancelable: true, detail: 2 })
    );
  } finally {
    Date.now = realNow;
  }
}

describe('scoped notes DOM lookup', () => {
  test('the note preview tells how to open the note', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const app = createApp({
      render: () => h(DocxEditorNotePreview, { scopeId: 'footnote:1', text: 'Note', x: 0, y: 0 }),
    });
    app.mount(container);
    await flush();
    const hint = container.querySelector('[data-testid="docx-notes-preview-hint"]');
    expect(hint?.textContent).toBe('Double-click to open');
    app.unmount();
    container.remove();
  });

  test('two editors each paint their own pages root', async () => {
    const container = document.createElement('div');
    const editors: Editor[] = [];
    document.body.appendChild(container);
    const app = createApp({
      render: () =>
        h('div', { class: 'two-editors' }, [
          h('div', { class: 'docx-editor editor-one' }, [
            h(
              DocxEditorRoot,
              { document: SOURCE, onReady: (editor: Editor) => editors.push(editor) },
              {
                default: () => [
                  h(DocxEditorNotesChrome),
                  h(DocxEditorViewport, null, { default: () => h(DocxEditorContent) }),
                ],
              }
            ),
          ]),
          h('div', { class: 'docx-editor editor-two' }, [
            h(
              DocxEditorRoot,
              { document: SOURCE, onReady: (editor: Editor) => editors.push(editor) },
              {
                default: () => [
                  h(DocxEditorNotesChrome),
                  h(DocxEditorViewport, null, { default: () => h(DocxEditorContent) }),
                ],
              }
            ),
          ]),
        ]),
    });
    app.mount(container);
    await flush();
    const pagesRoots = container.querySelectorAll('.docx-pages');
    expect(pagesRoots.length).toBe(2);
    const firstChrome = container.querySelector('.editor-one [data-docx-notes-chrome]');
    const secondChrome = container.querySelector('.editor-two [data-docx-notes-chrome]');
    expect(editorInstanceScope(firstChrome)).toBe(container.querySelector('.editor-one'));
    expect(editorInstanceScope(secondChrome)).toBe(container.querySelector('.editor-two'));
    expect(editors).toHaveLength(2);
    const scopeSpies = editors.map((editor) => spyOn(editor, 'setActiveScope'));
    const firstReference = document.createElement('button');
    firstReference.dataset.docxNoteRef = '';
    firstReference.dataset.docxNoteScope = 'footnote:1';
    pagesRoots[0]?.appendChild(firstReference);
    // One click places the caret; only a double click opens the note.
    firstReference.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })
    );
    expect(
      scopeSpies.flatMap((spy) => spy.mock.calls.filter(([scope]) => scope.kind === 'note'))
    ).toEqual([]);
    firstReference.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    const noteCalls = scopeSpies.flatMap((spy) =>
      spy.mock.calls.filter(([scope]) => scope.kind === 'note')
    );
    expect(noteCalls).toEqual([[{ kind: 'note', id: 'footnote:1' }]]);
    // A click with no press behind it, as assistive technology sends, navigates at once.
    firstReference.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(
      scopeSpies.flatMap((spy) => spy.mock.calls.filter(([scope]) => scope.kind === 'note'))
    ).toHaveLength(2);
    // A tap: the engine leaves touch presses to the browser, so the click navigates.
    firstReference.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' })
    );
    firstReference.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })
    );
    expect(
      scopeSpies.flatMap((spy) => spy.mock.calls.filter(([scope]) => scope.kind === 'note'))
    ).toHaveLength(3);
    const noteCallCount = () =>
      scopeSpies.flatMap((spy) => spy.mock.calls.filter(([scope]) => scope.kind === 'note')).length;
    // A slower mouse double click, past the engine's window, still opens the note: `dblclick`
    // follows the system double-click speed.
    mouseDoubleClick([firstReference, firstReference], 800);
    expect(noteCallCount()).toBe(4);
    // A double click whose first click was beside the number does not navigate.
    mouseDoubleClick([pagesRoots[0] as HTMLElement, firstReference], 800);
    expect(noteCallCount()).toBe(4);
    for (const spy of scopeSpies) spy.mockRestore();
    app.unmount();
    container.remove();
  });
});

describe('hydration-safe stable ids', () => {
  test('useStableDocxId remains stable during hydration', async () => {
    const Probe = {
      setup() {
        const id = useStableDocxId('probe');
        return () => h('div', { id, 'data-probe': '' });
      },
    };
    const ssrHtml = await renderToString(createSSRApp(Probe));
    const container = document.createElement('div');
    container.innerHTML = ssrHtml;
    document.body.appendChild(container);
    const ssrId = container.querySelector('[data-probe]')?.id;
    const app = createSSRApp(Probe);
    app.mount(container);
    await nextTick();
    const clientId = container.querySelector('[data-probe]')?.id;
    expect(clientId).toBe(ssrId);
    app.unmount();
    container.remove();
  });
});

describe('image paste wiring', () => {
  test('Content prevents default paste when clipboard carries an image', async () => {
    const view = mountEditorTree(() => []);
    await flush();
    const surface = view.container.querySelector('.docx-paginated-surface') as HTMLElement;
    const file = new File([new Uint8Array([137, 80, 78, 71])], 'x.png', { type: 'image/png' });
    const item = { kind: 'file', type: 'image/png', getAsFile: () => file };
    const event = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, 'clipboardData', {
      value: { files: [file], items: [item] },
    });
    surface.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    view.unmount();
  });

  test('Content accepts image dragover at a page position and refuses a miss', async () => {
    const view = mountEditorTree(() => []);
    await flush();
    view.editor().setZoom(1);
    const pages = view.container.querySelector('.docx-pages') as HTMLElement;
    pages.getBoundingClientRect = () => new DOMRect(100, 50, 1000, 1000);
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array([137, 80, 78, 71])], 'x.png', { type: 'image/png' }));
    const clientX = 100 + (77 * 4) / 3;
    const clientY = 50 + (77 * 4) / 3;
    expect(view.editor().positionAtPoint(clientX, clientY)).not.toBeNull();
    const selection = view.editor().surface!.state().selection;
    const drag = (x: number, y: number) => {
      const event = new MouseEvent('dragover', {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
      });
      Object.defineProperty(event, 'dataTransfer', { value: data });
      pages.dispatchEvent(event);
      return event;
    };
    expect(drag(clientX, clientY).defaultPrevented).toBe(true);
    expect(data.dropEffect).toBe('copy');
    expect(drag(0, 0).defaultPrevented).toBe(true);
    expect(data.dropEffect).toBe('none');
    expect(view.editor().surface!.state().selection).toEqual(selection);
    view.unmount();
  });
});
