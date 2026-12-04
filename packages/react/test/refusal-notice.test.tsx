// The refusal notice in the packaged `<DocxEditor>` frame, and `DocxEditor.RefusalNotice`.
//
// A refused key, paste, or command says why in the reader's language, for a few seconds or
// until the next document change. It never shows over the write-lock notice.
// `refusalNotice={false}` removes it, an object restyles it, and `children` replaces it.

// MUST be first: happy-dom registration happens on import.
import './dom-setup.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, describe, expect, test } from 'bun:test';
import { act, cleanup, render } from '@testing-library/react';
import { docx } from '../../core/src/editor/__tests__/paginated-surface-fixtures.ts';
import { DocxEditor } from '../src/components/DocxEditor.tsx';
import type { DocxEditorRef } from '../src/types.ts';
import { createRef } from 'react';

/** A paragraph with an inline control that a lock keeps (`w:lock`, CT_Lock, §17.5.2.23). */
const DOC = docx(
  '<w:p><w:r><w:t xml:space="preserve">Before </w:t></w:r>' +
    '<w:sdt><w:sdtPr><w:lock w:val="sdtLocked"/><w:id w:val="7"/></w:sdtPr>' +
    '<w:sdtContent><w:r><w:t>inside</w:t></w:r></w:sdtContent></w:sdt>' +
    '<w:r><w:t xml:space="preserve"> after</w:t></w:r></w:p>'
);
const NOTICE = '.docx-refusal-notice';
const LOCKED = 'This content is locked';

afterEach(cleanup);

async function settle(): Promise<void> {
  for (let tick = 0; tick < 10; tick += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function mounted(element: (ref: React.Ref<DocxEditorRef>) => React.ReactElement) {
  const ref = createRef<DocxEditorRef>();
  const view = render(element(ref));
  await settle();
  const editor = ref.current!.getEditor()!;
  /** Backspace over the locked control, with one character on each side: refused. */
  const refuseBackspace = async () => {
    const surface = editor.surface!;
    const paragraphId = surface.session.paragraphIds()[0]!;
    surface.setSelection({
      anchor: { paragraphId, offset: 6 },
      head: { paragraphId, offset: 14 },
    });
    await act(async () => {
      view.container
        .querySelector('.docx-pages')!
        .dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })
        );
    });
  };
  return { ...view, editor, refuseBackspace };
}

describe('<DocxEditor refusalNotice>', () => {
  test('shows nothing before a refusal', async () => {
    const { container } = await mounted((ref) => <DocxEditor ref={ref} document={DOC} />);
    expect(container.querySelector(NOTICE)).toBeNull();
  });

  test('says why a key was refused, and hides at the next document change', async () => {
    const { container, editor, refuseBackspace } = await mounted((ref) => (
      <DocxEditor ref={ref} document={DOC} />
    ));
    await refuseBackspace();
    const notice = container.querySelector(NOTICE);
    expect(notice?.textContent).toBe(LOCKED);
    expect(notice?.getAttribute('data-source')).toBe('input');
    // The editor announces through its own live region; the notice is visual only.
    expect(notice?.getAttribute('role')).toBeNull();
    const paragraphId = editor.surface!.session.paragraphIds()[0]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 1 },
      head: { paragraphId, offset: 1 },
    });
    await act(async () => {
      expect(editor.exec({ type: 'insertText', text: 'x' }).ok).toBe(true);
    });
    expect(container.querySelector(NOTICE)).toBeNull();
  });

  test('never shows over the write-lock notice', async () => {
    const { container, editor } = await mounted((ref) => (
      <DocxEditor ref={ref} document={DOC} mode="view" />
    ));
    await act(async () => {
      editor.exec({ type: 'insertText', text: 'x' });
    });
    expect(container.querySelector('.docx-write-lock-notice')).not.toBeNull();
    expect(container.querySelector(NOTICE)).toBeNull();
  });

  test('refusalNotice={false} removes it, and an object restyles it', async () => {
    const hidden = await mounted((ref) => (
      <DocxEditor ref={ref} document={DOC} refusalNotice={false} />
    ));
    await hidden.refuseBackspace();
    expect(hidden.container.querySelector(NOTICE)).toBeNull();
    cleanup();
    const styled = await mounted((ref) => (
      <DocxEditor ref={ref} document={DOC} refusalNotice={{ className: 'mine' }} />
    ));
    await styled.refuseBackspace();
    expect(styled.container.querySelector(NOTICE)?.classList.contains('mine')).toBe(true);
  });

  test('children replace the notice and can dismiss it', async () => {
    let close: (() => void) | null = null;
    const { container, refuseBackspace } = await mounted((ref) => (
      <DocxEditor
        ref={ref}
        document={DOC}
        refusalNotice={{
          children: ({ refusal, message, dismiss }) => {
            close = dismiss;
            return <output data-testid="mine">{`${refusal.source}: ${message}`}</output>;
          },
        }}
      />
    ));
    await refuseBackspace();
    expect(container.querySelector(NOTICE)).toBeNull();
    expect(container.querySelector('[data-testid="mine"]')?.textContent).toBe(`input: ${LOCKED}`);
    await act(async () => close?.());
    expect(container.querySelector('[data-testid="mine"]')).toBeNull();
  });
});
