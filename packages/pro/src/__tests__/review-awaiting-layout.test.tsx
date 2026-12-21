/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// While a large open lays out its pages over several tasks, the React review rail holds back
// the cards whose pages have no layout yet. Before, they piled up at the top of the cover. The
// Vue twin is review-awaiting-layout-vue.test.ts.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import { act, cleanup, render } from '@testing-library/react';
import {
  DocxEditorContent,
  DocxEditorRoot,
  DocxEditorViewport,
  useDocxEditor,
} from '@docx-editor.dev/react';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { reviewModule } from '../index.ts';
import { DocxEditorReview, type ReviewItemView } from '../react/index.ts';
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
afterEach(() => cleanup());

test('cards wait for the pages of a progressive open and then take their places', async () => {
  let editor: DocxEditorInstance | null = null;
  function Probe() {
    editor = useDocxEditor() as DocxEditorInstance | null;
    return null;
  }
  const view = render(
    <DocxEditorRoot document={coverAndTrackedTableDocx()} fonts={[]} modules={[reviewModule()]}>
      <DocxEditorViewport>
        <DocxEditorContent />
        <Probe />
        <DocxEditorReview>
          {(item: ReviewItemView) => (
            <div data-card-key={item.key}>
              <DocxEditorReview.Card />
            </div>
          )}
        </DocxEditorReview>
      </DocxEditorViewport>
    </DocxEditorRoot>
  );
  const tick = (ms = 5) =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, ms));
    });
  expect(await followOpening(view.container, () => editor, tick)).toBeGreaterThan(0);
  await tick(30);
  await tick(30);
  await expectRowsBesideTheirPages(view.container, editor!, async (run) => {
    await act(async () => run());
    await tick(30);
  });
});
