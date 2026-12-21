import './dom-setup.ts';
import { expect, test } from 'bun:test';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { useRef } from 'react';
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
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.tsx';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.tsx';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.tsx';
import { act, cleanup, render } from '@testing-library/react';

type ActGlobal = { IS_REACT_ACT_ENVIRONMENT?: boolean };

// One object per hook instance, stable across its renders.
function useHookInstance() {
  return useRef({}).current;
}

test('selection read limits for hooks on mount, unmount, and remount', async () => {
  const global = globalThis as ActGlobal;
  const hadAct = 'IS_REACT_ACT_ENVIRONMENT' in global;
  const previousAct = global.IS_REACT_ACT_ENVIRONMENT;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  let recorder: ReturnType<typeof watchSelectors> | undefined;
  let editor: DocxEditorInstance | undefined;
  let latest: unknown;
  // Keep each note call on its own line for runtimes that omit tail calls.
  function Controls() {
    const note = useNoteScopeState();
    const properties = useNotePropertiesState();
    const bold = useEditorCommand('text.bold');
    const page = usePageSetup();
    const paragraph = useParagraphFormat();
    const indent = useParagraphIndent();
    const bookmarks = useBookmarks();
    const zoom = useZoom();
    const watermark = useWatermark();

    latest = {
      bold: bold.isActive,
      alignment: paragraph.format?.alignment,
      indent: indent.indent?.left,
      bookmark: bookmarks.bookmarks[0]?.atSelection,
      zoom: zoom.zoom,
      note: note,
      section: properties?.sectionIndex,
      watermark: watermark.watermark,
      page: page.pageSetup,
      enabled: [
        bold.isEnabled,
        page.isEnabled,
        paragraph.isEnabled,
        indent.isEnabled,
        bookmarks.isWritable,
        watermark.isEnabled,
      ],
    };
    return null;
  }
  const bytes = selectorFixture();
  const host = (copies: number) => (
    <DocxEditorRoot
      document={bytes}
      fonts={[]}
      onReady={(ready) => {
        editor = ready as DocxEditorInstance;
      }}
    >
      <DocxEditorViewport>
        <DocxEditorContent />
      </DocxEditorViewport>
      {Array.from({ length: copies }, (_, index) => (
        <Controls key={index} />
      ))}
    </DocxEditorRoot>
  );
  try {
    recorder = watchSelectors('react', state, useHookInstance);
    const view = render(host(2));
    await act(async () => {});
    expect(editor).toBeDefined();
    await verifySelectorMoves('react', {
      editor: editor!,
      recorder,
      read: () => latest,
      update: async (fn) => {
        await act(async () => {
          fn();
        });
      },
      show: (copies) => view.rerender(host(copies)),
    });
  } finally {
    cleanup();
    recorder?.restore();
    if (hadAct) global.IS_REACT_ACT_ENVIRONMENT = previousAct;
    else delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});
