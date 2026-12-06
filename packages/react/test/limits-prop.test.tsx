// The `limits` prop reaches the editor from `DocxEditor.Root` and the `DocxEditor` sugar, and a
// later change is compared by value before it warns.

import './dom-setup.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, describe, expect, test } from 'bun:test';
import { act, cleanup, render } from '@testing-library/react';
import { zipSync, strToU8 } from 'fflate';
import type { DocxEditorInstance, OoxmlPackageLimits } from '@docx-editor.dev/core/editor';
import { DocxEditor } from '../src/components/DocxEditor.tsx';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.tsx';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.tsx';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.tsx';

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

afterEach(cleanup);

function rootTree(limits: OoxmlPackageLimits | undefined, onReady: (editor: unknown) => void) {
  return (
    <DocxEditorRoot document={SOURCE} onReady={onReady} {...(limits ? { limits } : {})}>
      <DocxEditorViewport>
        <DocxEditorContent />
      </DocxEditorViewport>
    </DocxEditorRoot>
  );
}

describe('limits prop', () => {
  for (const host of ['root', 'sugar'] as const) {
    for (const limits of [{ maxXmlParts: 1 }, undefined] as const) {
      test(`${host} ${limits ? 'with a low part limit' : 'without limits'}`, async () => {
        let instance: DocxEditorInstance | null = null;
        const onReady = (editor: unknown) => {
          instance = editor as DocxEditorInstance;
        };
        await act(async () => {
          render(
            host === 'root' ? (
              rootTree(limits, onReady)
            ) : (
              <DocxEditor document={SOURCE} onReady={onReady} {...(limits ? { limits } : {})} />
            )
          );
        });
        const failure = instance!.snapshot().openFailure;
        if (limits) expect(failure?.code).toBe('open.part-limit');
        else expect(failure).toBeNull();
      });
    }
  }

  test('an equal new object does not warn; a changed value is ignored and warns once', async () => {
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(String(args[0]));
    const limitWarnings = () => warnings.filter((message) => message.includes('limits changed'));
    try {
      let instance: DocxEditorInstance | null = null;
      const onReady = (editor: unknown) => {
        instance = editor as DocxEditorInstance;
      };
      let view: ReturnType<typeof render> | null = null;
      await act(async () => {
        view = render(rootTree({ maxXmlParts: 1 }, onReady));
      });
      const first = instance!;
      await act(async () => {
        view!.rerender(rootTree({ maxXmlParts: 1 }, onReady));
      });
      expect(limitWarnings()).toHaveLength(0);

      await act(async () => {
        view!.rerender(rootTree({ maxXmlParts: 100 }, onReady));
      });
      await act(async () => {
        view!.rerender(rootTree(undefined, onReady));
      });
      expect(instance).toBe(first);
      expect(limitWarnings()).toHaveLength(1);
      // The editor keeps the limits it was created with.
      await act(async () => {
        first.load(SOURCE);
      });
      expect(first.snapshot().openFailure?.code).toBe('open.part-limit');
    } finally {
      console.warn = original;
    }
  });
});
