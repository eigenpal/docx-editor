// The `localFonts` prop reaches the editor from `DocxEditor.Root` and the `DocxEditor` sugar,
// and a changed value applies to the live editor through `setLocalFonts`.
// A stub canvas reports Garamond as installed, so in `'detect'` the notice stays quiet; in
// `'off'` no family is installed, so the notice lists the rendered family.

import './dom-setup.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { act, cleanup, render } from '@testing-library/react';
import { zipSync, strToU8 } from 'fflate';
import type { DocxEditorInstance, LocalFontsMode } from '@docx-editor.dev/core/editor';
import { DocxEditor } from '../src/components/DocxEditor.tsx';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.tsx';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.tsx';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.tsx';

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

afterEach(cleanup);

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

describe('localFonts prop', () => {
  for (const host of ['root', 'sugar'] as const) {
    for (const mode of ['off', 'detect', undefined] as const) {
      test(`${host} with ${mode ?? 'the default'}`, async () => {
        let instance: DocxEditorInstance | null = null;
        const onReady = (editor: unknown) => {
          instance = editor as DocxEditorInstance;
        };
        const props = mode ? { localFonts: mode } : {};
        await act(async () => {
          render(
            host === 'root' ? (
              <DocxEditorRoot document={SOURCE} onReady={onReady} {...props}>
                <DocxEditorViewport>
                  <DocxEditorContent />
                </DocxEditorViewport>
              </DocxEditorRoot>
            ) : (
              <DocxEditor document={SOURCE} onReady={onReady} {...props} />
            )
          );
        });
        expect(instance!.snapshot().fontSubstitutions ?? []).toEqual(expected(mode));
      });
    }
  }

  test('a changed value applies in place and keeps an unsaved edit and undo history', async () => {
    const instances: DocxEditorInstance[] = [];
    const tree = (mode: LocalFontsMode) => (
      <DocxEditorRoot
        document={SOURCE}
        localFonts={mode}
        onReady={(editor) => instances.push(editor as DocxEditorInstance)}
      >
        <DocxEditorViewport>
          <DocxEditorContent />
        </DocxEditorViewport>
      </DocxEditorRoot>
    );
    let rerender: (ui: React.ReactElement) => void = () => {};
    await act(async () => {
      ({ rerender } = render(tree('detect')));
    });
    const editor = instances.at(-1)!;
    expect(editor.snapshot().fontSubstitutions ?? []).toEqual([]);
    const surface = editor.surface!;
    surface.type('A');
    const edited = surface.session.bodyText();
    await act(async () => rerender(tree('off')));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(instances).toHaveLength(1);
    expect(editor.surface).toBe(surface);
    expect(surface.session.bodyText()).toBe(edited);
    expect(editor.snapshot().canUndo).toBe(true);
    expect(editor.snapshot().fontSubstitutions ?? []).toEqual(['Garamond']);
    surface.undo();
    expect(surface.session.bodyText()).not.toBe(edited);
  });

  test('a changed value that is not a mode warns and keeps the mode', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const instances: DocxEditorInstance[] = [];
      const tree = (mode: LocalFontsMode) => (
        <DocxEditorRoot
          document={SOURCE}
          localFonts={mode}
          onReady={(editor) => instances.push(editor as DocxEditorInstance)}
        >
          <DocxEditorViewport>
            <DocxEditorContent />
          </DocxEditorViewport>
        </DocxEditorRoot>
      );
      let rerender: (ui: React.ReactElement) => void = () => {};
      await act(async () => {
        ({ rerender } = render(tree('off')));
      });
      await act(async () => rerender(tree('Detect' as 'off')));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(warn.mock.calls.some(([message]) => String(message).includes('Detect'))).toBe(true);
      expect(instances.at(-1)!.snapshot().fontSubstitutions ?? []).toEqual(['Garamond']);
    } finally {
      warn.mockRestore();
    }
  });
});
