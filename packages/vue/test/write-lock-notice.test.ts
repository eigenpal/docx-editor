// The write-lock notice in the packaged `<DocxEditor>` frame, and `DocxEditorWriteLockNotice`.
// The twin of the React suite: the notice shows while `snapshot().writeLock` is set and goes
// away when the lock ends; `writeLockNotice: false` removes it; an object restyles it; and
// `children` replaces it with the host's own component.

import './dom-setup.ts';

import { afterEach, describe, expect, test } from 'bun:test';
import { h } from 'vue';
import {
  deferredTrackedDocx,
  trackedDocx,
} from '../../core/src/editor/__tests__/paginated-surface-fixtures.ts';
import type { DocxEditorWriteLockNoticeContext } from '../src/editor/DocxEditorWriteLockNotice';
import { DocxEditorToolbar } from '../src/editor/toolbar';
import { flush, mountEditorTree, mountSugarAsync, nextTick } from './helpers/mount';

const NOTICE = '.docx-write-lock-notice';

afterEach(() => {
  document.body.innerHTML = '';
});

async function settle(): Promise<void> {
  await flush();
  await nextTick();
}

describe('<DocxEditor writeLockNotice>', () => {
  test('shows nothing while edits are allowed', async () => {
    const view = await mountSugarAsync();
    await settle();
    expect(view.container.querySelector(NOTICE)).toBeNull();
  });

  test('says why a read-only editor refuses edits, without a hover', async () => {
    const view = await mountSugarAsync({ mode: 'view' });
    await settle();
    const notice = view.container.querySelector(NOTICE);
    expect(notice?.textContent).toBe('This document is read-only.');
    expect(notice?.getAttribute('data-code')).toBe('readOnly');
    expect(notice?.getAttribute('role')).toBeNull();
  });

  test('follows the viewing mode in and out', async () => {
    const view = await mountSugarAsync();
    await settle();
    view.editor().exec({ type: 'setEditingMode', mode: 'viewing' });
    await settle();
    expect(view.container.querySelector(NOTICE)?.getAttribute('data-code')).toBe('viewing');
    view.editor().exec({ type: 'setEditingMode', mode: 'editing' });
    await settle();
    expect(view.container.querySelector(NOTICE)).toBeNull();
  });

  test('writeLockNotice false removes it, and an object restyles it', async () => {
    const hidden = await mountSugarAsync({ mode: 'view', writeLockNotice: false });
    await settle();
    expect(hidden.container.querySelector(NOTICE)).toBeNull();
    const styled = await mountSugarAsync({ mode: 'view', writeLockNotice: { className: 'mine' } });
    await settle();
    expect(styled.container.querySelector(NOTICE)?.classList.contains('mine')).toBe(true);
  });

  test('children replace the notice and receive the lock and the message', async () => {
    const children = ({ lock, message }: DocxEditorWriteLockNoticeContext) =>
      h('output', { 'data-testid': 'mine' }, `${lock.code}: ${message}`);
    const view = await mountSugarAsync({ mode: 'view', writeLockNotice: { children } });
    await settle();
    expect(view.container.querySelector(NOTICE)).toBeNull();
    expect(view.container.querySelector('[data-testid="mine"]')?.textContent).toBe(
      'readOnly: This document is read-only.'
    );
  });
});

const request = trackedDocx('<w:writeProtection w:recommended="1"/>');

test('accepting the recommendation stays read-only and the menu offers a copy', async () => {
  const view = await mountSugarAsync({ document: request });
  await settle();
  const offer = view.container.querySelector(NOTICE + ' [role="group"]')!;
  expect(offer.getAttribute('aria-label')).toContain('recommends opening');
  const read = offer.querySelector('button')!;
  expect(read.textContent).toBe('Open read-only');
  expect(read.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))).toBe(
    false
  );
  read.click();
  await settle();
  expect(view.editor().snapshot().editable).toBe(false);
  expect(view.container.querySelector(NOTICE)?.getAttribute('data-write-protection')).toBe(
    'readOnly'
  );
  expect(view.container.querySelector(NOTICE + ' button')).toBeNull();
  view.container.querySelector<HTMLElement>('[data-menu="file"] > [role="menuitem"]')!.click();
  await settle();
  expect(
    view.container.querySelector('[role="menuitem"][data-slot="file.save"]')?.textContent
  ).toContain('Save a copy');
});

test('the host receives Save only after the reader chooses editing', async () => {
  let saves = 0;
  const view = await mountSugarAsync({ document: request, onSave: () => saves++ });
  await settle();
  const shortcut = () =>
    view.container
      .querySelector('.docx-pages')!
      .dispatchEvent(
        new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true })
      );
  shortcut();
  expect(saves).toBe(0);
  const edit = view.container.querySelectorAll<HTMLButtonElement>(NOTICE + ' button')[1]!;
  expect(edit.textContent).toBe('Edit document');
  edit.click();
  await settle();
  expect(view.container.querySelector(NOTICE)).toBeNull();
  expect(view.editor().snapshot().editable).toBe(true);
  shortcut();
  expect(saves).toBe(1);
});

test('an empty request never presents an editing choice', async () => {
  const view = await mountSugarAsync({ document: trackedDocx('<w:writeProtection/>') });
  await settle();
  expect(view.container.querySelector(NOTICE)?.textContent).toContain('Save a copy');
  expect(view.container.querySelector(NOTICE + ' button')).toBeNull();
});

test('Save cannot overwrite the next file before its settings load', async () => {
  let saves = 0;
  const view = await mountSugarAsync({ onSave: () => saves++ });
  await settle();
  const editor = view.editor();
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
  pressDuringLoad();
  await editor.save();
  await settle();
  expect(editor.snapshot().writeProtection?.kind).toBe('readOnly');
  expect(saves).toBe(0);
});

test('a composed Save button checks the live file before a rerender', async () => {
  let saves = 0;
  const view = mountEditorTree(() => [
    h(
      DocxEditorToolbar,
      {
        preset: false,
        onSave: () => {
          saves++;
        },
      },
      () => h(DocxEditorToolbar.Save)
    ),
  ]);
  await settle();
  const button = () => view.container.querySelector<HTMLButtonElement>('[data-slot="file.save"]')!;
  const editor = view.editor();
  expect(button().disabled).toBe(false);
  editor.load(deferredTrackedDocx('<w:writeProtection/>'));
  button().click();
  expect(saves).toBe(0);
  await editor.save();
  await settle();
  expect(button().disabled).toBe(true);
  editor.load(request);
  await settle();
  expect(button().disabled).toBe(true);
  editor.setEditingMode('editing');
  await settle();
  expect(button().disabled).toBe(false);
  button().click();
  expect(saves).toBe(1);
});
