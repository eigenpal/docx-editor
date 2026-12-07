/* eslint-disable react-hooks/rules-of-hooks -- Vue composables in defineComponent setup */
// The `local-fonts` prop reaches the editor from `DocxEditorRoot` and the `DocxEditor` sugar,
// and a changed value applies to the live editor through `setLocalFonts`. The permission button
// of the fonts guide shows for `'prompt'`.
// A stub canvas reports Garamond as installed, so in `'detect'` the notice stays quiet; in
// `'off'` no family is installed, so the notice lists the rendered family.

import './dom-setup.ts';

import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { createApp, defineComponent, h, ref, watch, type Component } from 'vue';
import { zipSync, strToU8 } from 'fflate';
import type {
  DocxEditorInstance,
  LocalFontAccess,
  LocalFontsMode,
} from '@docx-editor.dev/core/editor';
import { DocxEditor } from '../src/components/DocxEditor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport';
import { DocxEditorContent } from '../src/editor/DocxEditorContent';
import { useDocxEditor } from '../src/editor/context';
import { flush } from './helpers/mount';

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
    `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Garamond" w:hAnsi="Garamond"/></w:rPr>` +
      '<w:t>body text</w:t></w:r></w:p></w:body></w:document>'
  ),
});

afterEach(() => {
  document.body.innerHTML = '';
});

async function mount(component: Component, mode: () => LocalFontsMode | undefined) {
  const container = document.createElement('div');
  document.body.append(container);
  const ready: DocxEditorInstance[] = [];
  const app = createApp({
    render: () =>
      h(
        component,
        {
          document: SOURCE,
          // The kebab-case attribute a template writes as `local-fonts="off"`.
          ...(mode() !== undefined ? { 'local-fonts': mode() } : {}),
          onReady: (editor: unknown) => ready.push(editor as DocxEditorInstance),
        },
        component === DocxEditorRoot
          ? {
              default: () => h(DocxEditorViewport, null, { default: () => h(DocxEditorContent) }),
            }
          : undefined
      ),
  });
  app.mount(container);
  await flush();
  return { ready, unmount: () => app.unmount() };
}

// A canvas that measures Garamond differently from the generic baselines, so the probe finds
// it installed. Without a canvas, no family counts as installed.
const originalGetContext = HTMLCanvasElement.prototype.getContext;
beforeAll(() => {
  (HTMLCanvasElement.prototype as { getContext: unknown }).getContext = function getContext(
    kind: string
  ) {
    if (kind !== '2d') return null;
    let font = '';
    return {
      set font(value: string) {
        font = value;
      },
      get font() {
        return font;
      },
      measureText: (text: string) => ({
        width: text.length * (font.includes('"Garamond"') ? 7 : 10),
      }),
    };
  };
});
afterAll(() => {
  (HTMLCanvasElement.prototype as { getContext: unknown }).getContext = originalGetContext;
});

const expected = (mode: LocalFontsMode | undefined) => (mode === 'off' ? ['Garamond'] : []);

describe('local-fonts prop', () => {
  for (const [host, component] of [
    ['root', DocxEditorRoot],
    ['sugar', DocxEditor],
  ] as const) {
    for (const mode of ['off', 'detect', undefined] as const) {
      test(`${host} with ${mode ?? 'the default'}`, async () => {
        const mounted = await mount(component, () => mode);
        try {
          const editor = mounted.ready.at(-1)!;
          expect(editor.snapshot().fontSubstitutions ?? []).toEqual(expected(mode));
        } finally {
          mounted.unmount();
        }
      });
    }
  }

  test('a changed value applies in place and keeps an unsaved edit and undo history', async () => {
    const mode = ref<LocalFontsMode>('detect');
    const mounted = await mount(DocxEditorRoot, () => mode.value);
    try {
      const editor = mounted.ready.at(-1)!;
      expect(editor.snapshot().fontSubstitutions ?? []).toEqual([]);
      const surface = editor.surface!;
      surface.type('A');
      const edited = surface.session.bodyText();
      mode.value = 'off';
      await flush();
      expect(mounted.ready).toHaveLength(1);
      expect(editor.surface).toBe(surface);
      expect(surface.session.bodyText()).toBe(edited);
      expect(editor.snapshot().canUndo).toBe(true);
      expect(editor.snapshot().fontSubstitutions ?? []).toEqual(['Garamond']);
      surface.undo();
      expect(surface.session.bodyText()).not.toBe(edited);
    } finally {
      mounted.unmount();
    }
  });

  test("the guide's permission example shows its button for 'prompt'", async () => {
    // A browser with Local Font Access where the origin has not decided yet.
    const target = window as unknown as Record<string, unknown>;
    const nav = window.navigator as unknown as Record<string, unknown>;
    Object.defineProperty(target, 'queryLocalFonts', { configurable: true, value: async () => [] });
    Object.defineProperty(nav, 'permissions', {
      configurable: true,
      value: {
        query: async () => ({
          state: 'prompt',
          addEventListener: () => {},
          removeEventListener: () => {},
        }),
      },
    });
    // The component of `guides/fonts.mdx`, with the default `flush: 'pre'` watch.
    const ReadInstalledFontsButton = defineComponent({
      setup() {
        const editor = useDocxEditor();
        const state = ref<LocalFontAccess>();
        watch(
          editor,
          async (instance) => {
            state.value = instance ? await instance.localFontAccess() : undefined;
          },
          { immediate: true }
        );
        return () =>
          state.value === 'prompt'
            ? h('button', { type: 'button', 'data-read-fonts': '' }, 'Measure installed fonts')
            : null;
      },
    });
    const container = document.createElement('div');
    document.body.append(container);
    const app = createApp({
      render: () =>
        h(
          DocxEditorRoot,
          { document: SOURCE, 'local-fonts': 'read' },
          {
            default: () => [
              h(ReadInstalledFontsButton),
              h(DocxEditorViewport, null, { default: () => h(DocxEditorContent) }),
            ],
          }
        ),
    });
    try {
      app.mount(container);
      await flush();
      for (let tick = 0; tick < 20 && !container.querySelector('[data-read-fonts]'); tick += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      expect(container.querySelector('[data-read-fonts]')).not.toBeNull();
    } finally {
      app.unmount();
      delete target.queryLocalFonts;
      delete nav.permissions;
    }
  });

  test('a changed value that is not a mode warns and keeps the mode', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    const mode = ref<LocalFontsMode>('off');
    const mounted = await mount(DocxEditorRoot, () => mode.value);
    try {
      mode.value = 'Detect' as 'off';
      await flush();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(warn.mock.calls.some(([message]) => String(message).includes('Detect'))).toBe(true);
      expect(mounted.ready.at(-1)!.snapshot().fontSubstitutions ?? []).toEqual(['Garamond']);
    } finally {
      mounted.unmount();
      warn.mockRestore();
    }
  });
});
