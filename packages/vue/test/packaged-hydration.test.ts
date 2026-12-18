import './dom-setup.ts';

import { expect, test } from 'bun:test';
import {
  createRenderer,
  createSSRApp,
  defineComponent,
  h,
  nextTick,
  nodeOps,
  patchProp,
  ref,
} from 'vue';
import { renderToString } from 'vue/server-renderer';
import { DocxEditor } from '../src/components/DocxEditor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot';
import { useDocxEditor } from '../src/editor/context';
import { SOURCE, flushUntil } from './helpers/fixtures';

test('the full editor hydrates blank and saved documents before it opens them', async () => {
  const ready: unknown[] = [];
  const tree = () =>
    h(
      'div',
      ['blank' as const, SOURCE].map((source) =>
        h(DocxEditor, {
          document: source,
          fonts: [],
          onReady: (editor: unknown) => ready.push(editor),
        })
      )
    );
  // The server has no window. The client must reuse its chrome, including the loading screen.
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  let markup: string;
  try {
    Object.defineProperty(globalThis, 'window', { value: undefined, configurable: true });
    markup = await renderToString(createSSRApp({ render: tree }));
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'window', descriptor);
    else Reflect.deleteProperty(globalThis, 'window');
  }
  expect(ready).toHaveLength(0);
  const container = document.createElement('div');
  container.innerHTML = markup;
  const toolbars = [...container.querySelectorAll('[data-testid="docx-toolbar"]')];
  expect(toolbars).toHaveLength(2);
  const app = createSSRApp({ render: tree });
  const errors: string[] = [];
  const originalError = console.error;
  app.config.warnHandler = (message) => errors.push(message);
  console.error = (...args) => errors.push(args.join(' '));
  try {
    // Hydration can also start inside a container outside the live document.
    app.mount(container);
    document.body.append(container);
    await flushUntil(() => ready.length >= 2);
    expect(errors.filter((message) => /hydrat|mismatch/i.test(message))).toEqual([]);
    expect(ready).toHaveLength(2);
    expect(container.querySelectorAll('.docx-paginated-surface')).toHaveLength(2);
    for (const toolbar of toolbars) expect(container.contains(toolbar)).toBe(true);
    expect(container.textContent).toContain('hello world');
    const panes = [...container.querySelectorAll('.docx-nav')];
    expect(panes).toHaveLength(2);
    for (const pane of panes) {
      const tabs = [...pane.querySelectorAll<HTMLElement>('[role="tab"]')];
      expect(tabs).toHaveLength(3);
      for (const tab of tabs) {
        const panel = document.getElementById(tab.getAttribute('aria-controls')!);
        expect(pane.contains(panel)).toBe(true);
        expect(panel!.getAttribute('aria-labelledby')).toBe(tab.id);
        expect(document.getElementById(tab.id)).toBe(tab);
      }
    }
  } finally {
    console.error = originalError;
    app.unmount();
    container.remove();
  }
}, 15000);

test('a removed vnode still provides its editor during ordinary client setup on remount', async () => {
  const available: boolean[] = [];
  const Child = defineComponent({
    setup: function EditorProbe() {
      available.push(useDocxEditor().value !== null);
      return () => h('p', 'Child');
    },
  });
  const visible = ref(true);
  const cached = h(DocxEditorRoot, { document: 'blank', fonts: [] }, { default: () => [h(Child)] });
  // Use Vue's client renderer. The global renderer also hydrates cached nodes
  // once createSSRApp has run, even after Vue removes them from their parent.
  const { createApp } = createRenderer({ ...nodeOps, patchProp });
  const app = createApp({ render: () => (visible.value ? cached : null) });
  const host = document.createElement('div');
  try {
    app.mount(host);
    visible.value = false;
    await nextTick();
    visible.value = true;
    await nextTick();
    expect(available).toEqual([true, true]);
  } finally {
    app.unmount();
  }
});
