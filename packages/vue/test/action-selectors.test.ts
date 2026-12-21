import './dom-setup.ts';
import { expect, test } from 'bun:test';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { watchSelectors } from '../../../scripts/bench/action-selectors.ts';
import {
  selectorFixture,
  verifySelectorMoves,
} from '../../../scripts/bench/action-selector-case.ts';
import * as state from '../src/editor/useEditorState.ts';
import { useNoteScopeState, useNotePropertiesState } from '../src/editor/useNoteScopeState.ts';
import { useBookmarks } from '../src/editor/useBookmarks.ts';
import { useEditorCommand } from '../src/editor/useEditorCommand.ts';
import { usePageSetup } from '../src/editor/usePageSetup.ts';
import { useParagraphFormat } from '../src/editor/useParagraphFormat.ts';
import { useParagraphIndent } from '../src/editor/useParagraphIndent.ts';
import { useWatermark } from '../src/editor/useWatermark.ts';
import { useZoom } from '../src/editor/useZoom.ts';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.ts';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.ts';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.ts';
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import type { Editor } from '@docx-editor.dev/core/contracts/editor';

test('selection read limits for components that subscribe in setup', async () => {
  let recorder: ReturnType<typeof watchSelectors> | undefined;
  let editor: DocxEditorInstance | undefined;
  let latest: unknown;
  // Keep each note call on its own line for runtimes that omit tail calls.
  const Controls = defineComponent({
    setup: function SelectorControls() {
      const note = useNoteScopeState();
      const properties = useNotePropertiesState();
      const bold = useEditorCommand('text.bold');
      const page = usePageSetup();
      const paragraph = useParagraphFormat();
      const indent = useParagraphIndent();
      const bookmarks = useBookmarks();
      const zoom = useZoom();
      const watermark = useWatermark();
      return () => {
        latest = {
          bold: bold.isActive.value,
          alignment: paragraph.format.value?.alignment,
          indent: indent.indent.value?.left,
          bookmark: bookmarks.bookmarks.value[0]?.atSelection,
          zoom: zoom.zoom.value,
          note: note.value,
          section: properties.value?.sectionIndex,
          watermark: watermark.watermark.value,
          page: page.pageSetup.value,
          enabled: [
            bold.isEnabled.value,
            page.isEnabled.value,
            paragraph.isEnabled.value,
            indent.isEnabled.value,
            bookmarks.isWritable.value,
            watermark.isEnabled.value,
          ],
        };
        return null;
      };
    },
  });
  const copies = ref(2);
  const bytes = selectorFixture();
  let root: HTMLElement | undefined;
  let app: App | undefined;
  const flush = async (fn: () => void) => {
    fn();
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
  };
  try {
    // A setup call runs useEditorState once per hook instance.
    recorder = watchSelectors('vue', state, () => ({}));
    root = document.body.appendChild(document.createElement('div'));
    app = createApp({
      render: () =>
        h(
          DocxEditorRoot,
          {
            document: bytes,
            fonts: [],
            onReady: (ready: Editor) => {
              editor = ready as DocxEditorInstance;
            },
          },
          {
            default: () =>
              h(DocxEditorViewport, null, {
                default: () => [
                  h(DocxEditorContent),
                  ...Array.from({ length: copies.value }, (_, index) =>
                    h(Controls, { key: index })
                  ),
                ],
              }),
          }
        ),
    });
    app.mount(root);
    for (let i = 0; i < 10 && !editor; i++) await flush(() => {});
    expect(editor).toBeDefined();
    await verifySelectorMoves('vue', {
      editor: editor!,
      recorder,
      read: () => latest,
      update: flush,
      show: (count) => {
        copies.value = count;
      },
    });
  } finally {
    app?.unmount();
    root?.remove();
    recorder?.restore();
  }
});
