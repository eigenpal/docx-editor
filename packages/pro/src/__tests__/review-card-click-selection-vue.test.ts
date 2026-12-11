/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The Vue twin of review-card-click-selection.test.tsx (#2293).

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
import { afterEach, describe, expect, test } from 'bun:test';
import { COMMENTED_SOURCE, flush, mountReview, waitFor } from './review-vue-harness.ts';

afterEach(() => document.body.replaceChildren());

describe('a rail card press (Vue)', () => {
  test('a drag over card text selects it without activating; a plain click activates', async () => {
    // The React twin is in review-card-click-selection.test.tsx (#2293).
    const mounted = mountReview(COMMENTED_SOURCE);
    try {
      await flush();
      await waitFor(() => mounted.container.querySelector('[data-testid="review-card"]') !== null);
      mounted.editor().setActiveReviewItem(null);
      await flush();
      const card = () =>
        mounted.container.querySelector('[data-testid="review-card"]') as HTMLElement;
      const text = card().querySelector('.docx-review__text')!;
      expect(card().hasAttribute('data-active')).toBe(false);

      const selection = document.getSelection()!;
      selection.removeAllRanges();
      const press = (): boolean => {
        const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
        text.dispatchEvent(event);
        return event.defaultPrevented;
      };
      const click = () => text.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(press()).toBe(false);
      const range = document.createRange();
      range.setStart(text.firstChild!, 0);
      range.setEnd(text.firstChild!, 5);
      selection.addRange(range);
      click();
      await flush();
      expect(String(selection)).toBe('Check');
      expect(card().hasAttribute('data-active')).toBe(false);

      expect(press()).toBe(false);
      click();
      await flush();
      await waitFor(() => card().hasAttribute('data-active'));
      expect(card().hasAttribute('data-active')).toBe(true);
      selection.removeAllRanges();
    } finally {
      mounted.unmount();
    }
  });
});
