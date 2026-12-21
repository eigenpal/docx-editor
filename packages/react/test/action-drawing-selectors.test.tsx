import './dom-setup.ts';
import { useRef } from 'react';
import { expect, test } from 'bun:test';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { watchDrawingSelectors } from '../../../scripts/bench/action-drawing-selectors.ts';
import * as state from '../src/editor/useEditorState.ts';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.tsx';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.tsx';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.tsx';
import { DocxEditorChartType, DocxEditorShapeFill } from '../src/editor/objects/index.ts';
import { ImagePropertiesTrigger } from '../src/editor/images/index.ts';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function useHookInstance() {
  return useRef({}).current;
}

test('drawing selection read limits from hooks before and after unmounting', async () => {
  const recorder = watchDrawingSelectors('react', state, useHookInstance);
  let editor: DocxEditorInstance | undefined;
  const host = (visible: boolean) => (
    <DocxEditorRoot
      document={recorder.bytes}
      fonts={[]}
      onReady={(ready) => {
        editor = ready as DocxEditorInstance;
      }}
    >
      <DocxEditorViewport>
        <DocxEditorContent />
      </DocxEditorViewport>
      {visible && (
        <div>
          <DocxEditorChartType />
          <DocxEditorShapeFill />
          <ImagePropertiesTrigger />
        </div>
      )}
    </DocxEditorRoot>
  );
  const flush = async (fn: () => void) => {
    await act(async () => {
      fn();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  try {
    const view = render(host(true));
    for (let i = 0; i < 10 && !editor?.surface; i++) await flush(() => {});
    expect(editor).toBeDefined();
    await recorder.run(
      editor!,
      view.container,
      flush,
      () => view.rerender(host(false)),
      (element) => flush(() => fireEvent.click(element))
    );
  } finally {
    cleanup();
    recorder.restore();
  }
});
