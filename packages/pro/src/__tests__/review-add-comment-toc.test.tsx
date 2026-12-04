/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The margin comment button follows the `review.addComment` control in both adapters: it is
// absent for a range in a generated table of contents row (TOC field; ECMA-376 Part 1,
// 17.16.5.68), where a posted comment is refused, and present for other text.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, describe, expect, test } from 'bun:test';
import { act, cleanup, render } from '@testing-library/react';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorContent, DocxEditorRoot, DocxEditorViewport } from '@docx-editor.dev/react';
import { DocxEditorReview } from '../react/index.ts';
import { reviewModule } from '../index.ts';
import { docx, flush, mountReview, waitFor } from './review-vue-harness.ts';

const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const SOURCE = docx(
  `<w:p>${run('Before text')}</w:p>` +
    '<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:instrText> TOC \\o "1-1" </w:instrText>' +
    `<w:fldChar w:fldCharType="separate"/></w:r></w:p><w:p>${run('Entry one')}</w:p>` +
    '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
);
const BUTTON = '[data-testid="review-add-comment"]';

function selectIn(editor: DocxEditorInstance, index: number, from: number, to: number) {
  const paragraphId = editor.surface!.session.paragraphIds()[index]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
}

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe('the margin comment button on a table of contents row', () => {
  test('React: absent for a range in a row, present for other text', async () => {
    let instance: DocxEditorInstance | null = null;
    const view = render(
      <DocxEditorRoot
        document={SOURCE}
        author="Grace Hopper"
        modules={[reviewModule()]}
        onReady={(editor) => {
          instance = editor as DocxEditorInstance;
        }}
      >
        <DocxEditorViewport>
          <DocxEditorContent />
          <DocxEditorReview />
        </DocxEditorViewport>
      </DocxEditorRoot>
    );
    const editor = instance!;
    await act(async () => selectIn(editor, 0, 0, 6));
    expect(view.container.querySelector(BUTTON)).not.toBeNull();
    await act(async () => selectIn(editor, 2, 0, 5));
    expect(view.container.querySelector(BUTTON)).toBeNull();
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
});
