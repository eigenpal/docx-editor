/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Accept on the packaged card (React) reaches the editor's `reviewChangesDecided` event.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import type { ReviewChangesDecidedEvent } from '@docx-editor.dev/core';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorContent, DocxEditorRoot, DocxEditorViewport } from '@docx-editor.dev/react';
import { DocxEditorReview } from '../react/index.ts';
import { reviewModule } from '../index.ts';
import { BALLOON_SOURCE } from './review-balloons-harness.ts';

afterEach(() => cleanup());

test('Accept on a card reports one decision (React)', async () => {
  const events: ReviewChangesDecidedEvent[] = [];
  let editor: DocxEditorInstance | null = null;
  const view = render(
    <DocxEditorRoot
      document={BALLOON_SOURCE}
      author="Reviewer"
      modules={[reviewModule()]}
      onReady={(ready) => {
        editor = ready as DocxEditorInstance;
        editor.on('reviewChangesDecided', (event) => events.push(event));
      }}
    >
      <DocxEditorViewport>
        <DocxEditorContent />
        <DocxEditorReview />
      </DocxEditorViewport>
    </DocxEditorRoot>
  );
  await act(async () => {
    fireEvent.click(view.getAllByTestId('review-accept')[0]!);
  });
  expect(events).toHaveLength(1);
  expect(events[0]!.changes).toMatchObject([
    { item: { author: 'Ada Lovelace', text: 'added' }, outcome: 'accepted', requested: true },
  ]);
  await act(async () => void editor!.exec({ type: 'undo' }));
  expect(events.map(({ phase }) => phase)).toEqual(['decided', 'undone']);
});
