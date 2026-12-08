/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `createServer('blank')` opens the standard blank template, the same document the editor
// adapters open for `document="blank"`. It is a host creation value, not an Office.js member.
import { expect, test } from 'bun:test';
import { blankDocumentBytes } from '@docx-editor.dev/core/automation';
import { DocxEditor } from '../../index.ts';

test("createServer('blank') opens an empty document that edits and saves", async () => {
  const runtime = await DocxEditor.createServer('blank', { author: 'Agent' });
  try {
    await runtime.run(async (context) => {
      const body = context.document.body;
      body.load('text');
      await context.sync();
      expect(body.text).toBe('');
      body.paragraphs.getFirst().insertText('Hello', 'Start');
      await context.sync();
    });
    const reopened = await DocxEditor.createServer(await runtime.save());
    try {
      await reopened.run(async (context) => {
        const body = context.document.body;
        body.load('text');
        await context.sync();
        expect(body.text).toBe('Hello');
      });
    } finally {
      reopened.dispose();
    }
  } finally {
    runtime.dispose();
  }
});

test("createServer('blank') opens the template that blankDocumentBytes() returns", async () => {
  const fromValue = await DocxEditor.createServer('blank');
  const fromBytes = await DocxEditor.createServer(blankDocumentBytes());
  try {
    expect(await fromValue.save()).toEqual(await fromBytes.save());
  } finally {
    fromValue.dispose();
    fromBytes.dispose();
  }
});

test('createServer refuses any other string with InvalidArgument', async () => {
  await expect(DocxEditor.createServer('Blank' as unknown as 'blank')).rejects.toMatchObject({
    code: 'InvalidArgument',
  });
});
