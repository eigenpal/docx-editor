/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// While a large open lays out its pages over several tasks, the Vue review rail holds back the
// cards whose pages have no layout yet. Before, they piled up at the top of the cover. The
// React twin is review-awaiting-layout.test.tsx.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterAll, beforeAll, expect, test } from 'bun:test';
import { defineComponent, h } from 'vue';
import { useDocxEditor } from '@docx-editor.dev/vue';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { flush, mountEditorTree } from '../../../vue/test/helpers/mount.ts';
import { reviewModule } from '../index.ts';
import { DocxEditorReview, type ReviewItemView } from '../vue/index.ts';
import { installRailGeometry } from './review-rail-metrics-harness.ts';
import { installViewHeight } from './review-rail-render-work-harness.ts';
import {
  coverAndTrackedTableDocx,
  expectRowsBesideTheirPages,
  followOpening,
} from './review-awaiting-layout-fixture.ts';

let restore: (() => void)[] = [];
beforeAll(() => {
  restore = [installRailGeometry(), installViewHeight()];
});
afterAll(() => {
  for (const undo of restore) undo();
});

const tick = async (ms = 5) => {
  await new Promise((resolve) => setTimeout(resolve, ms));
  await flush();
};

test('cards wait for the pages of a progressive open and then take their places', async () => {
  let editor: DocxEditorInstance | null = null;
  const Probe = defineComponent({
    setup() {
      const instance = useDocxEditor();
      return () => {
        editor = instance.value as DocxEditorInstance | null;
        return null;
      };
    },
  });
  const slots = {
    item: ({ item }: { item: ReviewItemView }) =>
      h('div', { 'data-card-key': item.key }, [h(DocxEditorReview.Card)]),
  };
  const mounted = mountEditorTree(
    () => [],
    coverAndTrackedTableDocx(),
    () => [h(Probe), h(DocxEditorReview, null, slots)],
    [reviewModule()],
    { fonts: [] }
  );
  try {
    expect(await followOpening(mounted.container, () => editor, tick)).toBeGreaterThan(0);
    await tick(30);
    await tick(30);
    await expectRowsBesideTheirPages(mounted.container, editor!, async (run) => {
      run();
      await tick(30);
    });
  } finally {
    mounted.unmount();
  }
});
