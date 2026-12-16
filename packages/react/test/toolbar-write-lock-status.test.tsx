// The toolbar says why it is disabled. While the editor refuses edits at the selection
// (`snapshot().writeLock`), `DocxEditor.Toolbar` shows a short status with the full reason as
// its tooltip and for assistive technology. A host with its own layout and no write-lock
// notice still shows the reason, for example with the caret left in a table of contents.

// MUST be first: happy-dom registration happens on import.
import './dom-setup.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, describe, expect, test } from 'bun:test';
import type { ReactNode } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { docx } from '../../core/src/editor/__tests__/paginated-surface-fixtures.ts';
import { DocxEditor } from '../src/components/DocxEditor.tsx';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.tsx';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.tsx';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.tsx';
import { DocxEditorToolbar } from '../src/editor/toolbar/index.ts';

const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const BEGIN =
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-1" \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>';
const END = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
// 0 Before, 1 a TOC row, 2 the closing line, 3 After.
const DOC = docx(
  `<w:p>${run('Before')}</w:p><w:p>${BEGIN}${run('Entry 1')}</w:p><w:p>${END}</w:p><w:p>${run('After')}</w:p>`
);
const STATUS = '.docx-toolbar__write-lock';

const RealResizeObserver = global.ResizeObserver;
afterEach(() => {
  cleanup();
  global.ResizeObserver = RealResizeObserver;
});

/** Records what the bar observes, so a test can see the status join the measurement. */
class RecordingResizeObserver {
  static readonly observed = new Set<Element>();
  observe(element: Element): void {
    RecordingResizeObserver.observed.add(element);
  }
  unobserve(): void {}
  disconnect(): void {}
}

function mountTree(toolbar: ReactNode) {
  let editor: DocxEditorInstance | undefined;
  const view = render(
    <DocxEditorRoot document={DOC} onReady={(ready) => (editor = ready as DocxEditorInstance)}>
      {toolbar}
      <DocxEditorViewport>
        <DocxEditorContent />
      </DocxEditorViewport>
    </DocxEditorRoot>
  );
  return { ...view, editor: () => editor! };
}

async function settle(): Promise<void> {
  for (let tick = 0; tick < 10; tick += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function caretIn(editor: DocxEditorInstance, index: number): void {
  const paragraphId = editor.surface!.session.paragraphIds()[index]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: 1 },
    head: { paragraphId, offset: 1 },
  });
}

describe('DocxEditor.Toolbar write-lock status', () => {
  test('a composed toolbar says why it is disabled while the caret is in a table of contents', async () => {
    let editor: DocxEditorInstance | undefined;
    const { container } = render(
      <DocxEditorRoot document={DOC} onReady={(ready) => (editor = ready as DocxEditorInstance)}>
        <DocxEditorToolbar />
        <DocxEditorViewport>
          <DocxEditorContent />
        </DocxEditorViewport>
      </DocxEditorRoot>
    );
    await settle();
    expect(container.querySelector(STATUS)).toBeNull();

    await act(async () => caretIn(editor!, 1));
    const status = container.querySelector(STATUS)!;
    expect(status.getAttribute('data-code')).toBe('tableOfContents');
    expect(status.querySelector('[aria-hidden="true"]:not(svg)')?.textContent).toBe(
      'Cursor in table of contents'
    );
    const reason = 'Table of contents entries are read-only.';
    expect(status.getAttribute('title')).toBe(reason);
    expect(status.querySelector('.docx-editor-sr-only')?.textContent).toBe(reason);
    // It sits in the bar, which a host renders wherever it likes.
    expect(status.closest('[data-testid="docx-toolbar"]')).not.toBeNull();

    await act(async () => caretIn(editor!, 3));
    expect(container.querySelector(STATUS)).toBeNull();
  });

  test('a generated row stays protected without a floating notice and still supports custom notices', async () => {
    const view = mountTree(
      <>
        <DocxEditor.WriteLockNotice />
        <DocxEditor.WriteLockNotice>
          {({ lock }) => <output data-test-lock={lock.code} />}
        </DocxEditor.WriteLockNotice>
      </>
    );
    await settle();
    await act(async () => caretIn(view.editor(), 1));
    expect(view.container.querySelector('.docx-write-lock-notice')).toBeNull();
    expect(view.container.querySelector('[data-test-lock=tableOfContents]')).not.toBeNull();
    await act(async () => caretIn(view.editor(), 3));
    expect(view.container.querySelector('[data-test-lock]')).toBeNull();
  });

  test('writeLockStatus={false} hides it', async () => {
    let editor: DocxEditorInstance | undefined;
    const { container } = render(
      <DocxEditorRoot document={DOC} onReady={(ready) => (editor = ready as DocxEditorInstance)}>
        <DocxEditorToolbar writeLockStatus={false} />
        <DocxEditorViewport>
          <DocxEditorContent />
        </DocxEditorViewport>
      </DocxEditorRoot>
    );
    await settle();
    await act(async () => caretIn(editor!, 1));
    expect(editor!.snapshot().writeLock?.code).toBe('tableOfContents');
    expect(container.querySelector(STATUS)).toBeNull();
  });

  test('the packaged editor shows the reason once: in its notice, or in the bar without one', async () => {
    const withNotice = render(<DocxEditor document={DOC} mode="view" />);
    await settle();
    expect(withNotice.container.querySelector('.docx-write-lock-notice')).not.toBeNull();
    expect(withNotice.container.querySelector(STATUS)).toBeNull();
    cleanup();
    const withoutNotice = render(<DocxEditor document={DOC} mode="view" writeLockNotice={false} />);
    await settle();
    expect(withoutNotice.container.querySelector('.docx-write-lock-notice')).toBeNull();
    expect(withoutNotice.container.querySelector(STATUS)?.getAttribute('data-code')).toBe(
      'readOnly'
    );
  });

  test('the status joins the overflow measurement when it appears', async () => {
    RecordingResizeObserver.observed.clear();
    global.ResizeObserver = RecordingResizeObserver as unknown as typeof ResizeObserver;
    const { container, editor } = mountTree(<DocxEditorToolbar />);
    await settle();
    await act(async () => caretIn(editor(), 1));
    await settle();
    const status = container.querySelector(STATUS)!;
    expect(RecordingResizeObserver.observed.has(status)).toBe(true);
  });

  test('a host t translates the label and the sentence', async () => {
    const t = (key: string) =>
      key === 'toolbar.writeLock.tableOfContents'
        ? 'Im Inhaltsverzeichnis'
        : key === 'writeLock.tableOfContents'
          ? 'Das Inhaltsverzeichnis ist erzeugt.'
          : key;
    const { container, editor } = mountTree(<DocxEditorToolbar t={t} />);
    await settle();
    await act(async () => caretIn(editor(), 1));
    const status = container.querySelector(STATUS)!;
    expect(status.querySelector('span[aria-hidden="true"]')?.textContent).toBe(
      'Im Inhaltsverzeichnis'
    );
    expect(status.getAttribute('title')).toBe('Das Inhaltsverzeichnis ist erzeugt.');
  });

  test('a host places the part itself, in a preset bar or a preset={false} bar, and gets it once', async () => {
    const placed = mountTree(
      <DocxEditorToolbar>
        <DocxEditorToolbar.WriteLockStatus />
      </DocxEditorToolbar>
    );
    await settle();
    await act(async () => caretIn(placed.editor(), 1));
    expect(placed.container.querySelectorAll(STATUS)).toHaveLength(1);
    // It renders where the bar puts its own, not inside the fixed block for host children.
    expect(placed.container.querySelector(`[data-toolbar-fixed] ${STATUS}`)).toBeNull();
    cleanup();
    const own = mountTree(
      <DocxEditorToolbar preset={false}>
        <DocxEditorToolbar.WriteLockStatus />
      </DocxEditorToolbar>
    );
    await settle();
    await act(async () => caretIn(own.editor(), 1));
    expect(own.container.querySelectorAll(STATUS)).toHaveLength(1);
  });
});
