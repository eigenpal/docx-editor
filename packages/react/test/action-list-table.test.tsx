import './dom-setup.ts';
import { expect, test } from 'bun:test';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { useRef } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { runListTableCase, watchListTable } from '../../../scripts/bench/action-list-table-case.ts';
import * as state from '../src/editor/useEditorState.ts';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.tsx';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.tsx';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.tsx';
import { ContextMenu } from '../src/editor/contextmenu/index.ts';
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function useHookInstance() {
  return useRef({}).current;
}

test('list and table menu read limits in hooks', async () => {
  const recorder = watchListTable('react', state, useHookInstance);
  let editor: DocxEditorInstance | undefined;
  const update = async (fn: () => void) => {
    await act(async () => {
      fn();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  try {
    const view = render(
      <DocxEditorRoot
        document={recorder.bytes}
        fonts={[]}
        onReady={(ready) => {
          editor = ready as DocxEditorInstance;
        }}
      >
        <DocxEditorViewport>
          <DocxEditorContent />
          <ContextMenu t={(key: string) => key} />
        </DocxEditorViewport>
      </DocxEditorRoot>
    );
    await update(() => {});
    expect(editor).toBeDefined();
    recorder.attach(editor!);
    const credited = await runListTableCase(
      'react',
      { editor: editor!, container: view.container, update },
      recorder
    );
    expect(credited).toHaveLength(13);
  } finally {
    cleanup();
    recorder.restore();
  }
});
