/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The Vue margin comment button follows the `review.addComment` control: it is absent for a
// range in a generated table of contents row (TOC field; ECMA-376 Part 1, 17.16.5.68), where
// a posted comment is refused, and present for other text.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { flush, mountReview, waitFor } from './review-vue-harness.ts';
import { SOURCE, selectIn } from './review-add-comment-toc-fixture.ts';

const BUTTON = '[data-testid="review-add-comment"]';

afterEach(() => {
  document.body.replaceChildren();
});

test('Vue: absent for a range in a row, present for other text', async () => {
  const mounted = mountReview(SOURCE);
  try {
    await flush();
    await waitFor(() => mounted.container.querySelector('.docx-page') !== null);
    const editor = mounted.editor();
    selectIn(editor, 0, 0, 6);
    await flush();
    await waitFor(() => mounted.container.querySelector(BUTTON) !== null);
    selectIn(editor, 2, 0, 5);
    await flush();
    await waitFor(() => mounted.container.querySelector(BUTTON) === null);
    expect(mounted.container.querySelector(BUTTON)).toBeNull();
  } finally {
    mounted.unmount();
  }
});
