// The loading bar in the packaged `<DocxEditor>` frame, and `DocxEditorLoadingBar`. The twin of
// the React suite: the bar fills from the start of a long load until all pages are ready and
// keeps its element, without a role, when they are ready. `loadingBar: false` removes it, an
// object restyles it, and the `loadingBar` slot or `children` replaces it.

import './dom-setup.ts';

import { afterEach, describe, expect, test } from 'bun:test';
import { createSSRApp, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import type { Editor, EditorSnapshot } from '@docx-editor.dev/core/contracts/editor';
import type { TFunction } from '@docx-editor.dev/i18n';
import { docx, paragraph } from '../../core/src/editor/__tests__/paginated-surface-fixtures.ts';
import { DocxEditor } from '../src/components/DocxEditor';
import {
  DocxEditorLoadingBar,
  type DocxEditorLoadingBarContext,
} from '../src/editor/DocxEditorLoadingBar';
import { flushUntil } from './helpers/fixtures';
import { flush, mountSugarAsync, nextTick } from './helpers/mount';

/** Long enough to mount behind a painted frame and to load its later pages in steps. */
const LONG = docx(
  Array.from({ length: 1500 }, (_, index) =>
    paragraph(`${'A line of ordinary text in a long document. '.repeat(8)}${index}`)
  ).join('')
);
/** The same file with damaged parts. The directory at its end still tells the size. */
const BROKEN = LONG.slice().fill(0, 40, LONG.length >> 1);
const BAR = '.docx-loading-bar';
const FILL = '.docx-loading-bar__fill';
const HOST = '.docx-loading-bar-host';

afterEach(() => {
  document.body.innerHTML = '';
});

async function settle(): Promise<void> {
  await flush();
  await nextTick();
}

/**
 * Waits for a state of the editor. The host gets the editor with the `ready` event, and a busy
 * machine can fire that event some time after the mount.
 */
async function until(
  editor: () => Editor | undefined,
  check: (snapshot: EditorSnapshot) => boolean
): Promise<void> {
  await flushUntil(() => {
    const snapshot = editor()?.snapshot();
    return snapshot !== undefined && check(snapshot);
  }, 40_000);
  await settle();
}

/** Reports `loadingProgress` from `editor` as the test sets it, as a long open does. */
function progressOf(editor: Editor): (value: number | null) => Promise<void> {
  const real = editor.snapshot.bind(editor);
  let shown: number | null = null;
  let last: { from: EditorSnapshot; value: number | null; to: EditorSnapshot } | null = null;
  editor.snapshot = () => {
    const from = real();
    if (last?.from !== from || last.value !== shown)
      last = { from, value: shown, to: { ...from, loadingProgress: shown } };
    return last.to;
  };
  let mode: 'viewing' | 'editing' = 'editing';
  return async (value) => {
    shown = value;
    // Any state change notifies the chrome.
    mode = mode === 'editing' ? 'viewing' : 'editing';
    editor.exec({ type: 'setEditingMode', mode });
    await settle();
  };
}

async function mount(
  props: Record<string, unknown> = {},
  slots: Parameters<typeof mountSugarAsync>[1] = {}
) {
  const view = await mountSugarAsync({ fonts: [], ...props }, slots);
  await settle();
  let drive: ReturnType<typeof progressOf> | null = null;
  return {
    ...view,
    progress: (value: number | null) => (drive ??= progressOf(view.editor()))(value),
  };
}

const mine = ({ progress, label }: DocxEditorLoadingBarContext) => [
  h('output', { 'data-testid': 'mine' }, `${label}: ${progress}`),
];

describe('<DocxEditor loadingBar>', () => {
  test('sits alone in a toolbar group and is hidden from assistive technology at rest', async () => {
    const { container } = await mount();
    const bar = container.querySelector(BAR)!;
    // The stylesheet takes the box of a group with only the bar in it, so the row keeps its width.
    expect(bar.parentElement?.parentElement?.className).toContain('docx-toolbar');
    expect(bar.parentElement?.className).toBe('docx-toolbar__group');
    expect(bar.parentElement?.childElementCount).toBe(1);
    expect(bar.getAttribute('aria-hidden')).toBe('true');
    expect(bar.hasAttribute('data-loading')).toBe(false);
    expect(bar.hasAttribute('role')).toBe(false);
  });

  test('fills with the progress, then keeps its element to fade out', async () => {
    const { container, progress } = await mount();
    const bar = container.querySelector(BAR)!;
    await progress(0.25);
    expect(container.querySelector(BAR)).toBe(bar);
    expect(bar.getAttribute('role')).toBe('progressbar');
    expect(bar.getAttribute('aria-label')).toBe('Loading');
    expect(bar.getAttribute('aria-valuemin')).toBe('0');
    expect(bar.getAttribute('aria-valuemax')).toBe('100');
    expect(bar.getAttribute('aria-valuenow')).toBe('25');
    expect(bar.hasAttribute('aria-hidden')).toBe(false);
    expect(bar.hasAttribute('data-loading')).toBe(true);
    const fill = () => container.querySelector<HTMLElement>(FILL)!;
    const filling = fill();
    expect(filling.style.transform).toBe('scaleX(0.25)');
    await progress(0.5);
    expect(fill()).toBe(filling);
    expect(filling.style.transform).toBe('scaleX(0.5)');
    await progress(null);
    expect(container.querySelector(BAR)).toBe(bar);
    const full = fill();
    expect(full.style.transform).toBe('scaleX(1)');
    expect(bar.hasAttribute('data-loading')).toBe(false);
    expect(bar.hasAttribute('role')).toBe(false);
    expect(bar.getAttribute('aria-hidden')).toBe('true');
    // The next load fills another element, so it does not shrink from the full one.
    await progress(0.02);
    expect(container.querySelector(BAR)).toBe(bar);
    expect(fill()).not.toBe(full);
    expect(fill().style.transform).toBe('scaleX(0.02)');
  });

  test('loadingBar false removes it, and an object restyles it', async () => {
    const hidden = await mount({ loadingBar: false });
    await hidden.progress(0.5);
    expect(hidden.container.querySelector(BAR)).toBeNull();
    const styled = await mount({ loadingBar: { className: 'mine', style: { color: 'teal' } } });
    const bar = styled.container.querySelector<HTMLElement>(BAR)!;
    expect(bar.className).toBe('docx-loading-bar mine');
    expect(bar.style.color).toBe('teal');
  });

  for (const [name, props, slots] of [
    ['the loadingBar slot', {}, { loadingBar: mine }],
    ['children', { loadingBar: { children: mine } }, {}],
  ] as const) {
    test(`${name} replaces the bar while pages load`, async () => {
      const { container, progress } = await mount(props, slots as never);
      const shown = () => container.querySelector('[data-testid="mine"]');
      // The stylesheet gives this element no height. It stays, so the page never moves.
      const host = container.querySelector(HOST)!;
      expect(host.childElementCount).toBe(0);
      expect(host.hasAttribute('data-loading')).toBe(false);
      await progress(0.4);
      expect(host.hasAttribute('data-loading')).toBe(true);
      expect(container.querySelector(BAR)).toBeNull();
      expect(shown()?.parentElement).toBe(host as HTMLElement);
      expect(shown()?.textContent).toBe('Loading: 0.4');
      await progress(null);
      expect(container.querySelector(HOST)).toBe(host);
      expect(host.childElementCount).toBe(0);
      expect(host.hasAttribute('data-loading')).toBe(false);
    });
  }

  test('a long document moves the bar, and its last page ends it', async () => {
    const values: number[] = [];
    const view = await mount({ document: LONG }, {
      loadingBar: ({ progress }: DocxEditorLoadingBarContext) => {
        values.push(progress);
        return [h('i', { class: 'mine' })];
      },
    } as never);
    // Poll the engine and not the DOM: a failed DOM assertion formats the whole page tree.
    await until(
      view.editor,
      (snapshot) => snapshot.page.total > 50 && snapshot.loadingProgress === null
    );
    // It is there from the start of the load, before the first page.
    expect(values[0]).toBeLessThan(0.1);
    expect(values).toEqual([...values].sort((a, b) => a - b));
    expect(view.container.querySelector('.mine') === null).toBe(true);
    view.unmount();
  }, 45_000);

  test('a document that does not open ends the bar without a full fill', async () => {
    const view = await mount({ document: BROKEN });
    await until(view.editor, (snapshot) => snapshot.openFailure != null);
    expect(view.container.querySelector(BAR)!.hasAttribute('data-loading')).toBe(false);
    expect(view.container.querySelector<HTMLElement>(FILL)!.style.transform).toBe('scaleX(0)');
    view.unmount();
  }, 45_000);
});

describe('DocxEditorLoadingBar', () => {
  test('is the same part, and renders on the server without a document', async () => {
    expect(DocxEditor.LoadingBar).toBe(DocxEditorLoadingBar);
    const html = await renderToString(
      createSSRApp({ render: () => h(DocxEditorLoadingBar, { className: 'mine' }) })
    );
    expect(html).toContain('class="docx-loading-bar mine"');
    expect(html).toContain('aria-hidden="true"');
  });

  test('renders again only when the progress moves', async () => {
    let renders = 0;
    const counted = ((key: string) => (renders++, key)) as unknown as TFunction;
    const { progress } = await mount({ loadingBar: { t: counted } });
    const rest = renders;
    await progress(null);
    await progress(null);
    expect(renders).toBe(rest);
    await progress(0.5);
    expect(renders).toBe(rest + 1);
    await progress(0.5);
    expect(renders).toBe(rest + 1);
  });
});
