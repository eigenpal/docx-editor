// The write-lock notice in the packaged `<DocxEditor>` frame, and `DocxEditorWriteLockNotice`.
// The twin of the React suite: the notice shows while `snapshot().writeLock` is set and goes
// away when the lock ends; `writeLockNotice: false` removes it; an object restyles it; and
// `children` replaces it with the host's own component.

import './dom-setup.ts';

import { afterEach, describe, expect, test } from 'bun:test';
import { h } from 'vue';
import type { DocxEditorWriteLockNoticeContext } from '../src/editor/DocxEditorWriteLockNotice';
import { flush, mountSugarAsync, nextTick } from './helpers/mount';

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
