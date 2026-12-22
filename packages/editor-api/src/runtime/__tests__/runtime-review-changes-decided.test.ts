/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Decisions made through the browser runtime reach the editor's `reviewChangesDecided` event,
// as decisions made on a card do.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import type { ReviewChangesDecidedEvent } from '@docx-editor.dev/core';
import { DocxEditor } from '../../browser.ts';
import type { RequestContext } from '../../index.ts';
import { reviewModule } from '../../../../pro/src/review/review-module.ts';
import { docx, p } from './support/docx.ts';

const at = (id: number, author: string) =>
  `w:id="${id}" w:author="${author}" w:date="2026-01-02T03:04:05Z"`;
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const BODY =
  `<w:p>${run('Open at ')}<w:ins ${at(1, 'Ada')}>${run('nine')}</w:ins>${run('.')}</w:p>` +
  `<w:p>${run('Tea at ')}<w:ins ${at(2, 'Ada')}>${run('four ')}<w:del ${at(3, 'Ben')}><w:r><w:delText>sharp</w:delText></w:r></w:del></w:ins>${run('.')}</w:p>` +
  p('Bring a coat.');

async function heardFrom(
  ...steps: ((context: RequestContext) => Promise<void>)[]
): Promise<{ lines: string[][]; phases: string[]; ids: Set<string> }> {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: docx(BODY),
    author: 'Reviewer',
    modules: [reviewModule()],
  });
  const runtime = DocxEditor.createBrowser(editor, { author: 'Reviewer' });
  const events: ReviewChangesDecidedEvent[] = [];
  editor.on('reviewChangesDecided', (event) => events.push(event));
  try {
    for (const step of steps) await runtime.run(step);
    if (events.length > 0) {
      editor.exec({ type: 'undo' });
      editor.exec({ type: 'redo' });
    }
    return {
      lines: events.map(({ changes }) =>
        changes.map(
          ({ item, outcome, requested }) =>
            `${requested ? '' : '+'}${item.author} ${item.revisionKind} ${outcome}`
        )
      ),
      phases: events.map(({ phase }) => phase),
      ids: new Set(events.map(({ decisionId }) => decisionId)),
    };
  } finally {
    runtime.dispose();
    editor.destroy();
    container.remove();
  }
}

test('acceptAll reports one decision, and its undo and redo', async () => {
  const heard = await heardFrom(async (context) => {
    context.document.revisions.acceptAll();
    await context.sync();
  });
  expect(heard.phases).toEqual(['decided', 'undone', 'redone']);
  expect(heard.ids.size).toBe(1);
  expect(heard.lines[0]!.sort()).toEqual([
    'Ada insert accepted',
    'Ada insert accepted',
    'Ben delete accepted',
  ]);
});

test('one batch can hold both actions and a text edit', async () => {
  const heard = await heardFrom(async (context) => {
    const revisions = context.document.revisions;
    revisions.load('items/author,items/type');
    const coat = context.document.body.search('coat');
    coat.load('items');
    await context.sync();
    revisions.items[0]!.accept();
    // The second insertion holds Ben's deletion, which goes with it.
    revisions.items.filter((item) => item.author === 'Ada')[1]!.reject();
    coat.items[0]!.insertText('hat', 'Replace');
    await context.sync();
  });
  expect(heard.phases).toEqual(['decided', 'undone', 'redone']);
  for (const lines of heard.lines)
    expect([...lines].sort()).toEqual([
      '+Ben delete rejected',
      'Ada insert accepted',
      'Ada insert rejected',
    ]);
});

test('an edit with no decision reports nothing', async () => {
  const heard = await heardFrom(async (context) => {
    const coat = context.document.body.search('coat');
    coat.load('items');
    await context.sync();
    coat.items[0]!.insertText('hat', 'Replace');
    await context.sync();
  });
  expect(heard.phases).toEqual([]);
});
