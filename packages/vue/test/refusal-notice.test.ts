// The refusal notice in the packaged `<DocxEditor>` frame, and `DocxEditorRefusalNotice`.
// The twin of the React suite: a refused key says why until the next document change; it
// never shows over the write-lock notice; `refusalNotice: false` removes it; an object
// restyles it; and `children` replaces it with the host's own component.

import './dom-setup.ts';

import { afterEach, describe, expect, test } from 'bun:test';
import { h } from 'vue';
import { docx } from '../../core/src/editor/__tests__/paginated-surface-fixtures.ts';
import type { DocxEditorRefusalNoticeContext } from '../src/editor/DocxEditorRefusalNotice';
import { flush, mountSugarAsync, nextTick } from './helpers/mount';

/** A paragraph with an inline control that a lock keeps (`w:lock`, CT_Lock, §17.5.2.23). */
const DOC = docx(
  '<w:p><w:r><w:t xml:space="preserve">Before </w:t></w:r>' +
    '<w:sdt><w:sdtPr><w:lock w:val="sdtLocked"/><w:id w:val="7"/></w:sdtPr>' +
    '<w:sdtContent><w:r><w:t>inside</w:t></w:r></w:sdtContent></w:sdt>' +
    '<w:r><w:t xml:space="preserve"> after</w:t></w:r></w:p>'
);
const NOTICE = '.docx-refusal-notice';
const LOCKED = 'This content is locked';

afterEach(() => {
  document.body.innerHTML = '';
});

async function settle(): Promise<void> {
  await flush();
  await nextTick();
}

async function mounted(props: Record<string, unknown> = {}) {
  const view = await mountSugarAsync({ document: DOC, ...props });
  await settle();
  const select = (from: number, to = from) => {
    const surface = view.editor().surface!;
    const paragraphId = surface.session.paragraphIds()[0]!;
    surface.setSelection({
      anchor: { paragraphId, offset: from },
      head: { paragraphId, offset: to },
    });
  };
  /** Backspace over the locked control, with one character on each side: refused. */
  const refuseBackspace = async () => {
    select(6, 14);
    view.container
      .querySelector('.docx-pages')!
      .dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })
      );
    await settle();
  };
  return { ...view, select, refuseBackspace };
}

describe('<DocxEditor refusalNotice>', () => {
  test('says why a key was refused, and hides at the next document change', async () => {
    const view = await mounted();
    expect(view.container.querySelector(NOTICE)).toBeNull();
    await view.refuseBackspace();
    const notice = view.container.querySelector(NOTICE);
    expect(notice?.textContent).toBe(LOCKED);
    expect(notice?.getAttribute('data-source')).toBe('input');
    expect(notice?.getAttribute('role')).toBeNull();
    view.select(1);
    expect(view.editor().exec({ type: 'insertText', text: 'x' }).ok).toBe(true);
    await settle();
    expect(view.container.querySelector(NOTICE)).toBeNull();
  });

  test('never shows over the write-lock notice', async () => {
    const view = await mounted({ mode: 'view' });
    view.editor().exec({ type: 'insertText', text: 'x' });
    await settle();
    expect(view.container.querySelector('.docx-write-lock-notice')).not.toBeNull();
    expect(view.container.querySelector(NOTICE)).toBeNull();
  });

  test('refusalNotice false removes it, and an object restyles it', async () => {
    const hidden = await mounted({ refusalNotice: false });
    await hidden.refuseBackspace();
    expect(hidden.container.querySelector(NOTICE)).toBeNull();
    const styled = await mounted({ refusalNotice: { className: 'mine' } });
    await styled.refuseBackspace();
    expect(styled.container.querySelector(NOTICE)?.classList.contains('mine')).toBe(true);
  });

  test('children replace the notice and can dismiss it', async () => {
    let close: (() => void) | null = null;
    const view = await mounted({
      refusalNotice: {
        children: ({ refusal, message, dismiss }: DocxEditorRefusalNoticeContext) => {
          close = dismiss;
          return h('output', { 'data-testid': 'mine' }, `${refusal.source}: ${message}`);
        },
      },
    });
    await view.refuseBackspace();
    expect(view.container.querySelector(NOTICE)).toBeNull();
    expect(view.container.querySelector('[data-testid="mine"]')?.textContent).toBe(
      `input: ${LOCKED}`
    );
    (close as (() => void) | null)?.();
    await settle();
    expect(view.container.querySelector('[data-testid="mine"]')).toBeNull();
  });
});
