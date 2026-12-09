/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A refused tracked or range edit names a stable inner code that says why, so a caller can
// branch on `debugInfo.innerError.code` and the document stays unchanged.
//
// `sdt` (Inline-Level Structured Document Tag), ECMA-376 §17.5.2.31, `CT_SdtRun`; `lock`,
// §17.5.2.23, `CT_Lock`. `del` (Deleted Run Content), §17.13.5.14, and `ins` (Inserted Run
// Content), §17.13.5.18, both `CT_RunTrackChange`.

import { expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { DocxEditor } from '../../index.ts';
import { isDocxEditorError } from '../errors.ts';
import type { DocxEditorServerRuntime, RunCallback } from '../runtime.ts';
import { docx } from './support/docx.ts';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const PEER = 'w:author="Peer" w:date="2026-01-01T00:00:00Z"';
const inserted = (text: string) => `<w:ins w:id="9" ${PEER}>${run(text)}</w:ins>`;
const lockedControl = (content: string) =>
  `<w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
/** Text inside 31 nested smart tags: a strike would need a 32nd inline container. */
const deep = (text: string) =>
  `${'<w:smartTag>'.repeat(31)}${run(text)}${'</w:smartTag>'.repeat(31)}`;

async function documentXml(runtime: DocxEditorServerRuntime): Promise<string> {
  return strFromU8(unzipSync(await runtime.save())['word/document.xml']!);
}

async function refusal(
  body: string,
  edit: RunCallback<void>
): Promise<{ code: string; inner: string | undefined; unchanged: boolean }> {
  const runtime = await DocxEditor.createServer(docx(body), { author: 'Agent' });
  try {
    const before = await documentXml(runtime);
    try {
      await runtime.run(edit);
    } catch (error) {
      if (!isDocxEditorError(error)) throw error;
      return {
        code: error.code,
        inner: error.debugInfo.innerError?.code,
        unchanged: (await documentXml(runtime)) === before,
      };
    }
    throw new Error('the edit was not refused');
  } finally {
    runtime.dispose();
  }
}

test('a tracked deletion of a locked control that holds a tracked change names the revision rule', async () => {
  const body = `<w:p>${run('x ')}${lockedControl(run('AB') + inserted('CD'))}${run(' y')}</w:p>`;
  expect(
    await refusal(body, async (context) => {
      context.document.changeTrackingMode = 'TrackMineOnly';
      context.document.body.getRange('Content').delete();
      await context.sync();
    })
  ).toEqual({ code: 'NotImplemented', inner: 'edit.revision-unsupported', unchanged: true });
});

for (const mode of ['delete', 'replace'] as const) {
  test(`a tracked ${mode} past the inline nesting limit names the resource limit`, async () => {
    const body = `<w:p>${run('x ')}${deep('abcd')}${run(' y')}</w:p>`;
    expect(
      await refusal(body, async (context) => {
        context.document.changeTrackingMode = 'TrackMineOnly';
        const found = context.document.body.paragraphs.getFirst().search('bc');
        found.load('items');
        await context.sync();
        if (mode === 'delete') found.items[0]!.delete();
        else found.items[0]!.insertText('Z', 'Replace');
        await context.sync();
      })
    ).toEqual({ code: 'GeneralException', inner: 'edit.resource-limit', unchanged: true });
  });
}

test('a plain replacement of a control inside a tracked deletion names the revision rule', async () => {
  const struck =
    `<w:del w:id="8" ${PEER}><w:sdt><w:sdtPr><w:tag w:val="t"/></w:sdtPr><w:sdtContent>` +
    '<w:r><w:delText>inner</w:delText></w:r></w:sdtContent></w:sdt></w:del>';
  expect(
    await refusal(`<w:p>${run('a ')}${struck}${run(' b')}</w:p>`, async (context) => {
      context.document.contentControls.getFirst().getRange('Content').insertText('new', 'Replace');
      await context.sync();
    })
  ).toEqual({ code: 'NotImplemented', inner: 'edit.revision-unsupported', unchanged: true });
});

test('a plain replacement of part of a placeholder prompt names the argument rule', async () => {
  const control =
    '<w:sdt><w:sdtPr><w:showingPlcHdr/></w:sdtPr><w:sdtContent>' +
    `${run('Enter a name')}</w:sdtContent></w:sdt>`;
  expect(
    await refusal(`<w:p>${run('To: ')}${control}</w:p>`, async (context) => {
      const found = context.document.body.paragraphs.getFirst().search('a name');
      found.load('items');
      await context.sync();
      found.items[0]!.insertText('Ada', 'Replace');
      await context.sync();
    })
  ).toEqual({ code: 'NotSupported', inner: 'edit.invalid-argument', unchanged: true });
});
