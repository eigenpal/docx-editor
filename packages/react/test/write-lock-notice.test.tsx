// The write-lock notice in the packaged `<DocxEditor>` frame, and `DocxEditor.WriteLockNotice`.
//
// The notice shows while `snapshot().writeLock` is set, says why in the reader's language,
// and goes away when the lock ends. `writeLockNotice={false}` removes it, an object restyles
// it, and `children` replaces it with the host's own component.

// MUST be first: happy-dom registration happens on import.
import './dom-setup.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, describe, expect, test } from 'bun:test';
import { act, cleanup, render } from '@testing-library/react';
import { docx } from '../../core/src/editor/__tests__/paginated-surface-fixtures.ts';
import { DocxEditor } from '../src/components/DocxEditor.tsx';
import type { DocxEditorRef } from '../src/types.ts';
import { createRef } from 'react';

const DOC = docx('<w:p><w:r><w:t>Some text</w:t></w:r></w:p>');
const NOTICE = '.docx-write-lock-notice';

afterEach(cleanup);

async function settle(): Promise<void> {
  for (let tick = 0; tick < 10; tick += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

describe('<DocxEditor writeLockNotice>', () => {
  test('shows nothing while edits are allowed', async () => {
    const { container } = render(<DocxEditor document={DOC} />);
    await settle();
    expect(container.querySelector(NOTICE)).toBeNull();
  });

  test('says why a read-only editor refuses edits, without a hover', async () => {
    const { container } = render(<DocxEditor document={DOC} mode="view" />);
    await settle();
    const notice = container.querySelector(NOTICE);
    expect(notice?.textContent).toBe('This document is read-only.');
    expect(notice?.getAttribute('data-code')).toBe('readOnly');
    // The editor announces through its own live region; the notice is visual only.
    expect(notice?.getAttribute('role')).toBeNull();
  });

  test('follows the viewing mode in and out', async () => {
    const ref = createRef<DocxEditorRef>();
    const { container } = render(<DocxEditor ref={ref} document={DOC} />);
    await settle();
    const editor = ref.current!.getEditor()!;
    await act(async () => {
      editor.exec({ type: 'setEditingMode', mode: 'viewing' });
    });
    expect(container.querySelector(NOTICE)?.getAttribute('data-code')).toBe('viewing');
    await act(async () => {
      editor.exec({ type: 'setEditingMode', mode: 'editing' });
    });
    expect(container.querySelector(NOTICE)).toBeNull();
  });

  test('writeLockNotice={false} removes it, and an object restyles it', async () => {
    const hidden = render(<DocxEditor document={DOC} mode="view" writeLockNotice={false} />);
    await settle();
    expect(hidden.container.querySelector(NOTICE)).toBeNull();
    cleanup();
    const styled = render(
      <DocxEditor document={DOC} mode="view" writeLockNotice={{ className: 'mine' }} />
    );
    await settle();
    expect(styled.container.querySelector(NOTICE)?.classList.contains('mine')).toBe(true);
  });

  test('children replace the notice and receive the lock and the message', async () => {
    const { container } = render(
      <DocxEditor
        document={DOC}
        mode="view"
        writeLockNotice={{
          children: ({ lock, message }) => (
            <output data-testid="mine">{`${lock.code}: ${message}`}</output>
          ),
        }}
      />
    );
    await settle();
    expect(container.querySelector(NOTICE)).toBeNull();
    expect(container.querySelector('[data-testid="mine"]')?.textContent).toBe(
      'readOnly: This document is read-only.'
    );
  });
});
