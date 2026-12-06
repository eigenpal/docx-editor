// The `limits` prop reaches the editor from `DocxEditorRoot` and the `DocxEditor` sugar, and a
// later change is compared by value before it warns.

import './dom-setup.ts';

import { afterEach, describe, expect, test } from 'bun:test';
import { createApp, h, shallowRef, type Component } from 'vue';
import { zipSync, strToU8 } from 'fflate';
import type { DocxEditorInstance, OoxmlPackageLimits } from '@docx-editor.dev/core/editor';
import { DocxEditor } from '../src/components/DocxEditor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport';
import { DocxEditorContent } from '../src/editor/DocxEditorContent';
import { flush } from './helpers/mount';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

// Two XML parts: the package relationships part and the main document part.
const SOURCE = zipSync({
  '[Content_Types].xml': strToU8(
    `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
  ),
  '_rels/.rels': strToU8(
    `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
  ),
  'word/document.xml': strToU8(
    `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>ABC</w:t></w:r></w:p></w:body></w:document>`
  ),
});

afterEach(() => {
  document.body.innerHTML = '';
});

/** Mount `component`; `props` is read on every render, so a test can swap it reactively. */
async function mount(component: Component, props: () => Record<string, unknown>) {
  const container = document.createElement('div');
  document.body.append(container);
  const ready: DocxEditorInstance[] = [];
  const app = createApp({
    render: () =>
      h(
        component,
        {
          document: SOURCE,
          ...props(),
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

describe('limits prop', () => {
  for (const [host, component] of [
    ['root', DocxEditorRoot],
    ['sugar', DocxEditor],
  ] as const) {
    test(`${host} opens the document without limits`, async () => {
      const mounted = await mount(component, () => ({}));
      try {
        const editor = mounted.ready.at(-1)!;
        expect(editor.snapshot().openFailure).toBeNull();
        expect(editor.surface!.session.bodyText()).toBe('ABC');
      } finally {
        mounted.unmount();
      }
    });

    test(`${host} refuses the document over a configured part limit`, async () => {
      const mounted = await mount(component, () => ({ limits: { maxXmlParts: 1 } }));
      try {
        const editor = mounted.ready.at(-1)!;
        expect(editor.snapshot().openFailure?.code).toBe('open.part-limit');
      } finally {
        mounted.unmount();
      }
    });
  }

  test('an equal new object does not warn; a changed value is ignored and warns once', async () => {
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(String(args[0]));
    const limitWarnings = () => warnings.filter((message) => message.includes('limits changed'));
    const limits = shallowRef<OoxmlPackageLimits | undefined>({ maxXmlParts: 1 });
    try {
      const mounted = await mount(DocxEditorRoot, () =>
        limits.value ? { limits: limits.value } : {}
      );
      try {
        const first = mounted.ready.at(-1)!;
        limits.value = { maxXmlParts: 1 };
        await flush();
        expect(limitWarnings()).toHaveLength(0);

        limits.value = { maxXmlParts: 100 };
        await flush();
        limits.value = undefined;
        await flush();
        expect(mounted.ready.at(-1)).toBe(first);
        expect(limitWarnings()).toHaveLength(1);
        // The editor keeps the limits it was created with.
        first.load(SOURCE);
        expect(first.snapshot().openFailure?.code).toBe('open.part-limit');
      } finally {
        mounted.unmount();
      }
    } finally {
      console.warn = original;
    }
  });
});
