// The twin of the React suite: while the editor refuses edits at the selection
// (`snapshot().writeLock`), `DocxEditor.Toolbar` shows a short status with the full reason as
// its tooltip and for assistive technology, and the packaged editor shows the reason once.

import './dom-setup.ts';

import { afterEach, describe, expect, test } from 'bun:test';
import { h } from 'vue';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { docx } from '../../core/src/editor/__tests__/paginated-surface-fixtures.ts';
import {
  DocxEditorWriteLockNotice,
  type DocxEditorWriteLockNoticeContext,
} from '../src/editor/DocxEditorWriteLockNotice';
import { DocxEditorToolbar } from '../src/editor/toolbar';
import { flush, mountEditorTree, mountSugarAsync, nextTick } from './helpers/mount';

const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const BEGIN =
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-1" \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>';
const END = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
const DOC = docx(
  `<w:p>${run('Before')}</w:p><w:p>${BEGIN}${run('Entry 1')}</w:p><w:p>${END}</w:p><w:p>${run('After')}</w:p>`
);
const STATUS = '.docx-toolbar__write-lock';

const RealResizeObserver = global.ResizeObserver;
afterEach(() => {
  document.body.innerHTML = '';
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

async function settle(): Promise<void> {
  for (let tick = 0; tick < 5; tick += 1) {
    await flush();
    await nextTick();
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
    const view = mountEditorTree(() => h(DocxEditorToolbar), DOC);
    await settle();
    expect(view.container.querySelector(STATUS)).toBeNull();
    caretIn(view.editor(), 1);
    await settle();
    const status = view.container.querySelector(STATUS)!;
    expect(status.getAttribute('data-code')).toBe('tableOfContents');
    expect(status.querySelector('span[aria-hidden="true"]')?.textContent).toBe(
      'Cursor in table of contents'
    );
    const reason = 'Table of contents entries are read-only.';
    expect(status.getAttribute('title')).toBe(reason);
    expect(status.querySelector('.docx-editor-sr-only')?.textContent).toBe(reason);
    caretIn(view.editor(), 3);
    await settle();
    expect(view.container.querySelector(STATUS)).toBeNull();
  });

  test('a generated row stays protected without a floating notice and still supports custom notices', async () => {
    const view = mountEditorTree(
      () => [
        h(DocxEditorWriteLockNotice),
        h(DocxEditorWriteLockNotice, null, {
          default: ({ lock }: DocxEditorWriteLockNoticeContext) => [
            h('output', { 'data-test-lock': lock.code }),
          ],
        }),
      ],
      DOC
    );
    await settle();
    caretIn(view.editor(), 1);
    await settle();
    expect(view.container.querySelector('.docx-write-lock-notice')).toBeNull();
    expect(view.container.querySelector('[data-test-lock=tableOfContents]')).not.toBeNull();
    caretIn(view.editor(), 3);
    await settle();
    expect(view.container.querySelector('[data-test-lock]')).toBeNull();
  });

  test('writeLockStatus false hides it', async () => {
    const view = mountEditorTree(() => h(DocxEditorToolbar, { writeLockStatus: false }), DOC);
    await settle();
    caretIn(view.editor(), 1);
    await settle();
    expect(view.editor().snapshot().writeLock?.code).toBe('tableOfContents');
    expect(view.container.querySelector(STATUS)).toBeNull();
  });

  test('the packaged editor shows the reason once: in its notice, or in the bar without one', async () => {
    const withNotice = await mountSugarAsync({ mode: 'view' });
    await settle();
    expect(withNotice.container.querySelector('.docx-write-lock-notice')).not.toBeNull();
    expect(withNotice.container.querySelector(STATUS)).toBeNull();
    const withoutNotice = await mountSugarAsync({ mode: 'view', writeLockNotice: false });
    await settle();
    expect(withoutNotice.container.querySelector('.docx-write-lock-notice')).toBeNull();
    expect(withoutNotice.container.querySelector(STATUS)?.getAttribute('data-code')).toBe(
      'readOnly'
    );
  });

  test('the status joins the overflow measurement when it appears', async () => {
    RecordingResizeObserver.observed.clear();
    global.ResizeObserver = RecordingResizeObserver as unknown as typeof ResizeObserver;
    const view = mountEditorTree(() => h(DocxEditorToolbar), DOC);
    await settle();
    caretIn(view.editor(), 1);
    await settle();
    const status = view.container.querySelector(STATUS)!;
    expect(RecordingResizeObserver.observed.has(status)).toBe(true);
  });

  test('a host places the part itself, in a preset bar or a bar with preset false, and gets it once', async () => {
    const placed = mountEditorTree(
      () => h(DocxEditorToolbar, null, { default: () => [h(DocxEditorToolbar.WriteLockStatus)] }),
      DOC
    );
    await settle();
    caretIn(placed.editor(), 1);
    await settle();
    expect(placed.container.querySelectorAll(STATUS)).toHaveLength(1);
    // It renders where the bar puts its own, not inside the fixed block for host children.
    expect(placed.container.querySelector(`[data-toolbar-fixed] ${STATUS}`)).toBeNull();
    const own = mountEditorTree(
      () =>
        h(
          DocxEditorToolbar,
          { preset: false },
          {
            default: () => [h(DocxEditorToolbar.WriteLockStatus)],
          }
        ),
      DOC
    );
    await settle();
    caretIn(own.editor(), 1);
    await settle();
    expect(own.container.querySelectorAll(STATUS)).toHaveLength(1);
  });

  test('a host t translates the label and the sentence', async () => {
    const t = (key: string) =>
      key === 'toolbar.writeLock.tableOfContents'
        ? 'Im Inhaltsverzeichnis'
        : key === 'writeLock.tableOfContents'
          ? 'Das Inhaltsverzeichnis ist erzeugt.'
          : key;
    const view = mountEditorTree(() => h(DocxEditorToolbar, { t }), DOC);
    await settle();
    caretIn(view.editor(), 1);
    await settle();
    const status = view.container.querySelector(STATUS)!;
    expect(status.querySelector('span[aria-hidden="true"]')?.textContent).toBe(
      'Im Inhaltsverzeichnis'
    );
    expect(status.getAttribute('title')).toBe('Das Inhaltsverzeichnis ist erzeugt.');
  });
});
