/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `ContentControl.delete(false)` on a block control that fills a table cell. A cell holds at
// least one block-level element (CT_Tc, §17.4.65), so the cell keeps an empty paragraph.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import {
  cell,
  docx,
  mainXmlOf,
  p,
  reopen,
  row,
  serverRuntime,
  table,
} from './support/documents.ts';

const control = (text: string) =>
  `<w:sdt><w:sdtPr><w:tag w:val="${text}"/><w:richText/></w:sdtPr>` +
  `<w:sdtContent>${p(text)}</w:sdtContent></w:sdt>`;

/** The first cell's markup, without paragraph identity attributes. */
async function firstCell(runtime: Awaited<ReturnType<typeof serverRuntime>>): Promise<string> {
  const xml = (await mainXmlOf(runtime)).replace(/ w14:\w+="[^"]*"/g, '');
  return /<w:tc>.*?<\/w:tc>/.exec(xml)![0];
}

describe('deleting a control that fills a table cell', () => {
  test('leaves an empty paragraph in the cell, also after reopening', async () => {
    const runtime = await serverRuntime(
      docx(table(row(cell(control('one')), cell(p('right')))) + p('after'))
    );
    await runtime.run(async (context) => {
      context.document.contentControls.getFirst().delete(false);
      await context.sync();
    });
    expect(await firstCell(runtime)).toBe('<w:tc><w:p/></w:tc>');
    expect(await firstCell(await reopen(runtime))).toBe('<w:tc><w:p/></w:tc>');
  });

  test('deleting every control of one cell in one batch leaves one paragraph', async () => {
    const runtime = await serverRuntime(
      docx(table(row(cell(control('one') + control('two')), cell(p('right')))) + p('after'))
    );
    await runtime.run(async (context) => {
      const controls = context.document.contentControls;
      controls.load('items');
      await context.sync();
      for (const item of controls.items) item.delete(false);
      await context.sync();
    });
    expect(await firstCell(runtime)).toBe('<w:tc><w:p/></w:tc>');
  });

  test('keeping the content leaves the content in the cell', async () => {
    const runtime = await serverRuntime(
      docx(table(row(cell(control('one')), cell(p('right')))) + p('after'))
    );
    await runtime.run(async (context) => {
      context.document.contentControls.getFirst().delete(true);
      await context.sync();
    });
    expect(await firstCell(runtime)).toBe('<w:tc><w:p><w:r><w:t>one</w:t></w:r></w:p></w:tc>');
  });
});
