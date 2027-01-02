// The loading bar in the packaged `<DocxEditor>` frame, and `DocxEditor.LoadingBar`.
//
// The bar fills from the start of a long load until all pages are ready. Its element stays in
// place when the pages are ready, without a role, so the stylesheet can fade it. `loadingBar={false}`
// removes it, an object restyles it, and `children` replaces it with the host's own component.

// MUST be first: happy-dom registration happens on import.
import './dom-setup.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, describe, expect, test } from 'bun:test';
import { createRef, useId } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import type { Editor, EditorSnapshot } from '@docx-editor.dev/core/contracts/editor';
import type { TFunction } from '@docx-editor.dev/i18n';
import { docx, paragraph } from '../../core/src/editor/__tests__/paginated-surface-fixtures.ts';
import { DocxEditor } from '../src/components/DocxEditor.tsx';
import {
  DocxEditorLoadingBar,
  type DocxEditorLoadingBarProps,
} from '../src/editor/DocxEditorLoadingBar.tsx';
import type { DocxEditorProps, DocxEditorRef } from '../src/types.ts';

const DOC = docx('<w:p><w:r><w:t>Some text</w:t></w:r></w:p>');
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

afterEach(cleanup);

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
    await act(async () => void editor.exec({ type: 'setEditingMode', mode }));
    await settle();
  };
}

async function settle(): Promise<void> {
  for (let tick = 0; tick < 5; tick += 1)
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
}

const done = (editor: Editor) =>
  editor.snapshot().page.total > 50 && editor.snapshot().loadingProgress === null;

async function mount(props: Partial<DocxEditorProps> = {}) {
  const ref = createRef<DocxEditorRef>();
  const view = render(<DocxEditor ref={ref} document={DOC} fonts={[]} {...props} />);
  await settle();
  let drive: ReturnType<typeof progressOf> | null = null;
  const getEditor = () => ref.current!.getEditor()!;
  return {
    ...view,
    getEditor,
    progress: (value: number | null) => (drive ??= progressOf(getEditor()))(value),
  };
}

describe('<DocxEditor loadingBar>', () => {
  test('sits alone in a toolbar group and is hidden from assistive technology at rest', async () => {
    const { container } = await mount();
    const bar = container.querySelector(BAR)!;
    // The stylesheet takes the box of a group with only the bar in it, so the row keeps its width.
    expect(bar.parentElement?.parentElement?.className).toContain('docx-toolbar');
    expect(bar.parentElement?.className).toBe('docx-toolbar__group');
    expect(bar.parentElement?.childNodes.length).toBe(1);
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

  test('loadingBar={false} removes it, and an object restyles it', async () => {
    const hidden = await mount({ loadingBar: false });
    await hidden.progress(0.5);
    expect(hidden.container.querySelector(BAR)).toBeNull();
    // No empty group stays in the toolbar.
    expect(hidden.container.querySelector('.docx-toolbar > .docx-toolbar__group:empty')).toBeNull();
    cleanup();
    const styled = await mount({ loadingBar: { className: 'mine', style: { color: 'teal' } } });
    const bar = styled.container.querySelector<HTMLElement>(BAR)!;
    expect(bar.className).toBe('docx-loading-bar mine');
    expect(bar.style.color).toBe('teal');
  });

  const replacement: DocxEditorLoadingBarProps['children'] = ({ progress: value, label }) => {
    const id = useId();
    return <output id={id} data-testid="mine">{`${label}: ${value}`}</output>;
  };
  test.each([
    ['renderLoadingBar', { renderLoadingBar: replacement }],
    ['loadingBar.children', { loadingBar: { children: replacement } }],
  ])('%s replaces the bar while pages load, and can call hooks', async (_, props) => {
    const { container, progress } = await mount(props);
    const mine = () => container.querySelector('[data-testid="mine"]');
    // The stylesheet gives this element no height. It stays, so the page never moves.
    const host = container.querySelector(HOST)!;
    expect(host.closest('.docx-toolbar')).not.toBeNull();
    expect(host.childElementCount).toBe(0);
    expect(host.hasAttribute('data-loading')).toBe(false);
    await progress(0.4);
    expect(host.hasAttribute('data-loading')).toBe(true);
    expect(container.querySelector(BAR)).toBeNull();
    expect(mine()?.parentElement).toBe(host as HTMLElement);
    expect(mine()?.textContent).toBe('Loading: 0.4');
    await progress(null);
    expect(container.querySelector(HOST)).toBe(host);
    expect(host.childElementCount).toBe(0);
    expect(host.hasAttribute('data-loading')).toBe(false);
  });

  test('a long document moves the bar, and its last page ends it', async () => {
    const values: number[] = [];
    const view = await mount({
      document: LONG,
      loadingBar: { children: ({ progress }) => (values.push(progress), (<i className="mine" />)) },
    });
    const editor = view.getEditor();
    // Poll the engine and not the DOM: see `loading-part.test.tsx`.
    for (let turn = 0; turn < 2000 && !done(editor); turn += 1) await settle();
    await settle();
    // It is there from the start of the load, before the first page.
    expect(values[0]).toBeLessThan(0.1);
    expect(values).toEqual([...values].sort((a, b) => a - b));
    expect(done(editor)).toBe(true);
    expect(view.container.querySelector('.mine') === null).toBe(true);
  }, 45_000);

  test('a document that does not open ends the bar without a full fill', async () => {
    const { container, getEditor } = await mount({ document: BROKEN });
    const failed = () => getEditor().snapshot().openFailure != null;
    for (let turn = 0; turn < 2000 && !failed(); turn += 1) await settle();
    await settle();
    expect(failed()).toBe(true);
    expect(container.querySelector(BAR)!.hasAttribute('data-loading')).toBe(false);
    expect(container.querySelector<HTMLElement>(FILL)!.style.transform).toBe('scaleX(0)');
  }, 45_000);
});

describe('renderLoadingBar warnings', () => {
  test('warns once for each case where it cannot render', async () => {
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (message: string) => void warnings.push(message);
    try {
      const mine = () => <i />;
      const cases: Partial<DocxEditorProps>[] = [
        { chrome: false, renderLoadingBar: mine },
        { loadingBar: false, renderLoadingBar: mine },
        { loadingBar: { children: mine }, renderLoadingBar: mine },
        { loadingBar: { className: 'mine' }, renderLoadingBar: mine },
      ];
      for (const props of [...cases, ...cases]) {
        await mount(props);
        cleanup();
      }
    } finally {
      console.warn = original;
    }
    const ours = warnings.filter((message) => message.includes('renderLoadingBar'));
    expect(ours.length).toBe(3);
    expect(ours[0]).toContain('chrome={false}');
    expect(ours[1]).toContain('loadingBar={false}');
    expect(ours[2]).toContain('loadingBar.children');
  });
});

describe('DocxEditor.LoadingBar', () => {
  test('is the same part, and renders on the server without a document', () => {
    expect(DocxEditor.LoadingBar).toBe(DocxEditorLoadingBar);
    const html = renderToString(<DocxEditorLoadingBar className="mine" />);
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
