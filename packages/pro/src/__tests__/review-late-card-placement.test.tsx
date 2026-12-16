/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The React review state follows the pages a large open lays out in background tasks: a card
// on a late page gets its place once those pages are published, with no other change.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, expect, test } from 'bun:test';
import { act, cleanup, render } from '@testing-library/react';
import {
  DocxEditorContent,
  DocxEditorRoot,
  DocxEditorViewport,
  useDocxEditor,
} from '@docx-editor.dev/react';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { useReview } from '../react/index.ts';
import { reviewModule } from '../index.ts';
import { freshAnchor, lateCommentDocx } from './review-late-card-fixture.ts';

afterEach(() => cleanup());

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 10));

test('a comment card on a late page moves beside its words when a large open finishes', async () => {
  const seen: { editor: DocxEditorInstance | null } = { editor: null };
  function Probe() {
    seen.editor = useDocxEditor() as DocxEditorInstance | null;
    const { items } = useReview();
    const card = items.find((item) => item.kind === 'comment');
    return <output data-anchor={`${card?.pageIndex ?? 'none'}:${card?.anchorY ?? 'none'}`} />;
  }
  const view = render(
    <DocxEditorRoot document={lateCommentDocx()} fonts={[]} modules={[reviewModule()]}>
      <DocxEditorViewport>
        <DocxEditorContent />
        <Probe />
      </DocxEditorViewport>
    </DocxEditorRoot>
  );
  const shown = () => view.container.querySelector('output')!.getAttribute('data-anchor');
  const deadline = Date.now() + 20_000;
  // Wait until the editor has published its last page.
  while (Date.now() < deadline && (!seen.editor || seen.editor.snapshot().isOpening)) {
    await act(tick);
  }
  await act(tick);
  await act(tick);
  const expected = freshAnchor(seen.editor!);
  expect(Number(expected.split(':')[0])).toBeGreaterThan(5);
  expect(shown()).toBe(expected);
});
