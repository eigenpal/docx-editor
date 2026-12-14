/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The Vue review state follows the pages a large open lays out in background tasks: a card on
// a late page gets its place once those pages are published, with no other change.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { defineComponent, h } from 'vue';
import { flush, mountEditorTree } from '../../../vue/test/helpers/mount.ts';
import { useReview } from '../vue/index.ts';
import { reviewModule } from '../index.ts';
import { freshAnchor, lateCommentDocx } from './review-late-card-fixture.ts';

const Probe = defineComponent({
  setup() {
    const review = useReview();
    return () => {
      const card = review.items.value.find((item) => item.kind === 'comment');
      return h('output', {
        'data-anchor': `${card?.pageIndex ?? 'none'}:${card?.anchorY ?? 'none'}`,
      });
    };
  },
});

test('a comment card on a late page moves beside its words when a large open finishes', async () => {
  const mounted = mountEditorTree(
    () => [],
    lateCommentDocx(),
    () => [h(Probe)],
    [reviewModule()],
    { fonts: [] }
  );
  try {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && (!mounted.editor() || mounted.editor().snapshot().isOpening)) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
    await flush();
    const expected = freshAnchor(mounted.editor());
    expect(Number(expected.split(':')[0])).toBeGreaterThan(5);
    const shown = mounted.container.querySelector('output')!.getAttribute('data-anchor');
    expect(shown).toBe(expected);
  } finally {
    mounted.unmount();
  }
});
