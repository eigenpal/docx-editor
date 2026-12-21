import './dom-setup.ts';
import { expect, test } from 'bun:test';
import type { Editor } from '@docx-editor.dev/core/contracts/editor';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { createApp, h, nextTick } from 'vue';
import { sourceMapper } from './helpers/action-location.ts';
import {
  LIST_TABLE_HELPERS,
  runListTableCase,
  watchListTable,
} from '../../../scripts/bench/action-list-table-case.ts';
import * as state from '../src/editor/useEditorState.ts';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.ts';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.ts';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.ts';
import { DocxEditorContextMenu } from '../src/editor/contextmenu/index.ts';

test('list and table read limits after setup', async () => {
  const recorder = watchListTable('vue', state, () => ({}), sourceMapper(LIST_TABLE_HELPERS));
  let editor: DocxEditorInstance | undefined;
  const root = document.body.appendChild(document.createElement('div'));
  const app = createApp({
    render: () =>
      h(
        DocxEditorRoot,
        {
          document: recorder.bytes,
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
                h(DocxEditorContextMenu, { t: (key: string) => key }),
              ],
            }),
        }
      ),
  });
  const update = async (fn: () => void) => {
    fn();
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
  };
  try {
    app.mount(root);
    for (let i = 0; i < 10 && !editor; i++) await update(() => {});
    expect(editor).toBeDefined();
    recorder.attach(editor!);
    const credited = await runListTableCase(
      'vue',
      { editor: editor!, container: root, update },
      recorder
    );
    expect(credited).toHaveLength(13);
  } finally {
    app.unmount();
    root.remove();
    recorder.restore();
  }
});
