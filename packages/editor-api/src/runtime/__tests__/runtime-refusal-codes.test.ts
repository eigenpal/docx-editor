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

test('a plain replacement of part of a placeholder prompt names the indivisible rule', async () => {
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
  ).toEqual({ code: 'NotSupported', inner: 'edit.indivisible-content', unchanged: true });
});

test('an insertion inside a placeholder prompt names the indivisible rule', async () => {
  const control =
    '<w:sdt><w:sdtPr><w:showingPlcHdr/></w:sdtPr><w:sdtContent>' +
    `${run('Enter a name')}</w:sdtContent></w:sdt>`;
  expect(
    await refusal(`<w:p>${run('To: ')}${control}</w:p>`, async (context) => {
      const found = context.document.body.paragraphs.getFirst().search('a name');
      found.load('items');
      await context.sync();
      found.items[0]!.insertText('Ada', 'Start');
      await context.sync();
    })
  ).toEqual({ code: 'NotSupported', inner: 'edit.indivisible-content', unchanged: true });
});

// A tracked deletion that strikes a paragraph mark refuses the marks whose join would damage
// the document; each refusal names its rule. `sectPr` (Section Properties), §17.6.18.
const FIELD_BEGIN =
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>PAGE</w:instrText></w:r>';
const FIELD_END = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
const markCases = [
  ['ends a section', `<w:p><w:pPr><w:sectPr/></w:pPr>${run('one')}</w:p>`, 'edit.section-mark'],
  [
    // A control locked against removal cannot go with the deletion.
    'holds an inline content control locked against removal',
    `<w:p>${run('one ')}<w:sdt><w:sdtPr><w:lock w:val="sdtLocked"/></w:sdtPr><w:sdtContent>${run('c')}</w:sdtContent></w:sdt></w:p>`,
    'edit.tracked-structure-unsupported',
  ],
  [
    'opens a field that ends later',
    `<w:p>${run('one')}${FIELD_BEGIN}</w:p>`,
    'edit.field-structure',
  ],
] as const;
for (const [name, first, inner] of markCases) {
  test(`a tracked deletion across a mark that ${name} names ${inner}`, async () => {
    const second = name.startsWith('opens')
      ? `<w:p>${FIELD_END}${run('two')}</w:p>`
      : `<w:p>${run('two')}</w:p>`;
    expect(
      await refusal(first + second, async (context) => {
        context.document.changeTrackingMode = 'TrackMineOnly';
        context.document.body.getRange('Content').delete();
        await context.sync();
      })
    ).toEqual({ code: 'NotSupported', inner, unchanged: true });
  });
}

test('a tracked deletion of the last paragraph of a story names the structure rule', async () => {
  expect(
    await refusal(`<w:p>${run('one')}</w:p><w:p>${run('two')}</w:p>`, async (context) => {
      context.document.changeTrackingMode = 'TrackMineOnly';
      context.document.body.paragraphs.getLast().delete();
      await context.sync();
    })
  ).toEqual({ code: 'NotSupported', inner: 'edit.tracked-structure-unsupported', unchanged: true });
});

test('a tracked paragraph deletion past the mark check depth names the resource limit', async () => {
  const body = `<w:p>${run('one')}${'<w:smartTag>'.repeat(70)}${run('d')}${'</w:smartTag>'.repeat(70)}</w:p><w:p>${run('two')}</w:p>`;
  expect(
    await refusal(body, async (context) => {
      context.document.changeTrackingMode = 'TrackMineOnly';
      context.document.body.paragraphs.getFirst().delete();
      await context.sync();
    })
  ).toEqual({ code: 'NotSupported', inner: 'edit.resource-limit', unchanged: true });
});

test('a tracked deletion of the paragraph before a table names the structure rule', async () => {
  const table =
    '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc>' +
    `<w:p>${run('cell')}</w:p></w:tc></w:tr></w:tbl>`;
  expect(
    await refusal(`<w:p>${run('one')}</w:p>${table}<w:p>${run('two')}</w:p>`, async (context) => {
      context.document.changeTrackingMode = 'TrackMineOnly';
      context.document.body.paragraphs.getFirst().delete();
      await context.sync();
    })
  ).toEqual({ code: 'NotSupported', inner: 'edit.tracked-structure-unsupported', unchanged: true });
});

test('a tracked deletion of a paragraph mark inside a field instruction names the field rule', async () => {
  const body =
    `<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve">PAGE </w:instrText></w:r></w:p>` +
    `<w:p><w:r><w:instrText xml:space="preserve">\\* MERGEFORMAT</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>` +
    `${run('1')}<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p><w:p>${run('two')}</w:p>`;
  expect(
    await refusal(body, async (context) => {
      context.document.changeTrackingMode = 'TrackMineOnly';
      context.document.body.paragraphs.getFirst().delete();
      await context.sync();
    })
  ).toEqual({ code: 'NotSupported', inner: 'edit.field-structure', unchanged: true });
});

test('a deletion beside your own pending mark deletion names the own-change rule', async () => {
  const runtime = await DocxEditor.createServer(
    docx(`<w:p>${run('one')}</w:p><w:p>${run('two')}</w:p><w:p>${run('three')}</w:p>`),
    { author: 'Agent' }
  );
  let before = '';
  try {
    const failure = await runtime
      .run(async (context) => {
        context.document.changeTrackingMode = 'TrackMineOnly';
        const paragraphs = context.document.body.paragraphs;
        paragraphs.load('items');
        await context.sync();
        // The first sync proposes deleting the first paragraph mark.
        paragraphs.items[0]!.getRange('End')
          .expandTo(paragraphs.items[1]!.getRange('Start'))
          .delete();
        await context.sync();
        before = await documentXml(runtime);
        const found = paragraphs.items[1]!.search('tw');
        found.load('items');
        await context.sync();
        found.items[0]!.delete();
        await context.sync();
      })
      .then(
        () => null,
        (error: unknown) => error
      );
    if (!isDocxEditorError(failure)) throw new Error(`not refused: ${String(failure)}`);
    expect([failure.code, failure.debugInfo.innerError?.code]).toEqual([
      'NotImplemented',
      'edit.tracked-own-pending-change',
    ]);
    expect(await documentXml(runtime)).toBe(before);
  } finally {
    runtime.dispose();
  }
});

test('a line break in a single-line control names the argument rule', async () => {
  const control =
    '<w:sdt><w:sdtPr><w:text/></w:sdtPr><w:sdtContent>' + `${run('Name')}</w:sdtContent></w:sdt>`;
  expect(
    await refusal(`<w:p>${control}</w:p>`, async (context) => {
      context.document.contentControls.getFirst().insertText('a\vb', 'Replace');
      await context.sync();
    })
  ).toEqual({ code: 'InvalidArgument', inner: 'edit.invalid-argument', unchanged: true });
});
