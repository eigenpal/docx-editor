// A component that reads the editor snapshot while it renders can land buffered typing.
// The commit that this read makes must not notify another component's store subscription
// during that render. React reports such a notification as "Cannot update a component
// while rendering a different component".

import './dom-setup.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { act, cleanup, render } from '@testing-library/react';
import { useState } from 'react';
import { flushSync } from 'react-dom';
import { zipSync, strToU8 } from 'fflate';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.tsx';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.tsx';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.tsx';
import { useEditorState } from '../src/editor/useEditorState.ts';
import { useEditorCaret } from '../src/editor/useEditorCaret.ts';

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
    `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>Hello world</w:t></w:r></w:p></w:body></w:document>`
  ),
});

const selectPage = (snapshot: { page: { current: number } }) => snapshot.page.current;

/** Renders again on request, for a reason of its own, as a host component can. */
let renderPageReaderAgain: () => void = () => {};

function PageReader() {
  const [, setTick] = useState(0);
  renderPageReaderAgain = () => setTick((tick) => tick + 1);
  const page = useEditorState(selectPage);
  return <span data-testid="page">{page}</span>;
}

function CaretReader() {
  const caret = useEditorCaret();
  return <span data-testid="caret">{caret ? caret.offset : 'none'}</span>;
}

afterEach(cleanup);

describe('snapshot reads during render', () => {
  test('landing buffered typing does not update another component during render', async () => {
    let instance: DocxEditorInstance | null = null;
    const view = render(
      <DocxEditorRoot
        document={SOURCE}
        onReady={(editor) => {
          instance = editor as DocxEditorInstance;
        }}
      >
        <DocxEditorViewport>
          <DocxEditorContent />
        </DocxEditorViewport>
        <PageReader />
        <CaretReader />
      </DocxEditorRoot>
    );
    await act(async () => {});
    const editor = instance!;
    const paragraphId = editor.surface!.session.paragraphIds()[0]!;
    await act(async () => {
      editor.surface!.setSelection({
        anchor: { paragraphId, offset: 5 },
        head: { paragraphId, offset: 5 },
      });
    });
    expect(view.getByTestId('caret').textContent).toBe('5');

    const errors = spyOn(console, 'error');
    try {
      await act(async () => {
        // A commit made straight on the session, as one from another editor that shares
        // the store, moves the state without a snapshot read.
        editor.surface!.session.applyTreeOps([
          { op: 'insertText', paragraphId, offset: 11, text: '!' },
        ]);
        // The next keys wait in the input buffer for its timer.
        editor.surface!.enqueueType('XYZ');
        // The page reader renders before the commit's deferred store notification. Its
        // snapshot read derives the moved state, and that derive lands the buffered keys.
        flushSync(() => renderPageReaderAgain());
      });
      const renderPhaseUpdates = errors.mock.calls.filter((call) =>
        String(call[0]).includes('Cannot update a component')
      );
      expect(renderPhaseUpdates).toEqual([]);
    } finally {
      errors.mockRestore();
    }
    // The typed text landed, and the caret reader followed it.
    expect(editor.surface!.state().selection.head.offset).toBe(8);
    expect(view.getByTestId('caret').textContent).toBe('8');
  });
});
