// The write-lock notice in the packaged `<DocxEditor>` frame, and `DocxEditor.WriteLockNotice`.
//
// The notice shows while `snapshot().writeLock` is set, says why in the reader's language,
// and goes away when the lock ends. `writeLockNotice={false}` removes it, an object restyles
// it, and `children` replaces it with the host's own component.

// MUST be first: happy-dom registration happens on import.
import './dom-setup.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, describe, expect, test } from 'bun:test';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import {
  docx,
  deferredTrackedDocx,
  trackedDocx,
} from '../../core/src/editor/__tests__/paginated-surface-fixtures.ts';
import { DocxEditor } from '../src/components/DocxEditor.tsx';
import type { DocxEditorRef } from '../src/types.ts';
import { createRef } from 'react';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.tsx';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.tsx';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.tsx';
import { DocxEditorToolbar } from '../src/editor/toolbar/index.ts';
import type { Editor } from '@docx-editor.dev/core/contracts/editor';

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

const request = trackedDocx('<w:writeProtection w:recommended="1"/>');

test('accepting the recommendation stays read-only and the menu offers a copy', async () => {
  const ref = createRef<DocxEditorRef>();
  const view = render(<DocxEditor ref={ref} document={request} />);
  await settle();
  const offer = view.getByRole('group', { name: /recommends opening/ });
  const read = view.getByRole('button', { name: 'Open read-only' });
  expect(offer.contains(read)).toBe(true);
  expect(fireEvent.mouseDown(read)).toBe(false);
  fireEvent.click(read);
  await settle();
  expect(ref.current!.getEditor()!.snapshot().editable).toBe(false);
  expect(view.container.querySelector(NOTICE)?.getAttribute('data-write-protection')).toBe(
    'readOnly'
  );
  expect(view.queryByRole('button', { name: 'Edit document' })).toBeNull();
  fireEvent.click(view.container.querySelector('[data-menu="file"] > [role="menuitem"]')!);
  expect(
    view.container.querySelector('[role="menuitem"][data-slot="file.save"]')?.textContent
  ).toContain('Save a copy');
});

test('the host receives Save only after the reader chooses editing', async () => {
  let saves = 0;
  const ref = createRef<DocxEditorRef>();
  const view = render(<DocxEditor ref={ref} document={request} onSave={() => saves++} />);
  await settle();
  const shortcut = () =>
    fireEvent.keyDown(view.container.querySelector('.docx-pages')!, { key: 's', ctrlKey: true });
  shortcut();
  expect(saves).toBe(0);
  fireEvent.click(view.getByRole('button', { name: 'Edit document' }));
  await settle();
  expect(view.container.querySelector(NOTICE)).toBeNull();
  expect(ref.current!.getEditor()!.snapshot().editable).toBe(true);
  shortcut();
  expect(saves).toBe(1);
});

test('an empty request never presents an editing choice', async () => {
  const view = render(<DocxEditor document={trackedDocx('<w:writeProtection/>')} />);
  await settle();
  expect(view.container.querySelector(NOTICE)?.textContent).toContain('Save a copy');
  expect(view.container.querySelector(NOTICE + ' button')).toBeNull();
});

test('Save cannot overwrite the next file before its settings load', async () => {
  let saves = 0;
  const ref = createRef<DocxEditorRef>();
  const view = render(<DocxEditor ref={ref} document={DOC} onSave={() => saves++} />);
  await settle();
  const editor = ref.current!.getEditor()!;
  const trigger = view.container.querySelector<HTMLElement>(
    '[data-menu="file"] > [role="menuitem"]'
  )!;
  const pressDuringLoad = () => {
    editor.load(deferredTrackedDocx('<w:writeProtection/>'));
    expect(editor.snapshot().isOpening).toBe(true);
    expect(
      trigger.dispatchEvent(
        new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true })
      )
    ).toBe(false);
    expect(saves).toBe(0);
  };
  await act(async () => {
    pressDuringLoad();
    await editor.save();
  });
  await settle();
  expect(editor.snapshot().writeProtection?.kind).toBe('readOnly');
  expect(saves).toBe(0);
});

test('a composed Save button checks the live file before a rerender', async () => {
  let saves = 0;
  let editor!: Editor;
  const view = render(
    <DocxEditorRoot
      document={DOC}
      onReady={(ready) => {
        editor = ready;
      }}
    >
      <DocxEditorToolbar preset={false} onSave={() => saves++}>
        <DocxEditorToolbar.Save />
      </DocxEditorToolbar>
      <DocxEditorViewport>
        <DocxEditorContent />
      </DocxEditorViewport>
    </DocxEditorRoot>
  );
  await settle();
  const button = () => view.container.querySelector<HTMLButtonElement>('[data-slot="file.save"]')!;
  expect(button().disabled).toBe(false);
  await act(async () => {
    editor.load(deferredTrackedDocx('<w:writeProtection/>'));
    button().click();
    expect(saves).toBe(0);
    await editor.save();
  });
  await settle();
  expect(button().disabled).toBe(true);
  await act(async () => {
    editor.load(request);
  });
  expect(button().disabled).toBe(true);
  await act(async () => {
    editor.setEditingMode('editing');
  });
  expect(button().disabled).toBe(false);
  button().click();
  expect(saves).toBe(1);
});
