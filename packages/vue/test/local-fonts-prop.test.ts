// The `local-fonts` prop reaches the editor from `DocxEditorRoot` and the `DocxEditor` sugar.
// The test DOM has no canvas, so in `'detect'` every family counts as installed and the notice
// stays quiet; in `'off'` no family is installed, so the notice lists the rendered family.

import './dom-setup.ts';

import { afterEach, describe, expect, test } from 'bun:test';
import { createApp, h, ref, type Component } from 'vue';
import { zipSync, strToU8 } from 'fflate';
import type { DocxEditorInstance, LocalFontsMode } from '@docx-editor.dev/core/editor';
import { DocxEditor } from '../src/components/DocxEditor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport';
import { DocxEditorContent } from '../src/editor/DocxEditorContent';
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

  test('a changed value remounts the editor with the new mode', async () => {
    const mode = ref<LocalFontsMode>('detect');
    const mounted = await mount(DocxEditorRoot, () => mode.value);
    try {
      const first = mounted.ready.at(-1)!;
      expect(first.snapshot().fontSubstitutions ?? []).toEqual([]);
      mode.value = 'off';
      await flush();
      const second = mounted.ready.at(-1)!;
      expect(second).not.toBe(first);
      expect(second.snapshot().fontSubstitutions ?? []).toEqual(['Garamond']);
    } finally {
      mounted.unmount();
    }
  });
});
