/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A tracked deletion that strikes a content control whole (`w:del` > `w:sdt`). The control is
// deleted content, so writing into it is refused with a stable code; text inserted at a range
// inside its struck words lands after the deletion, as it does beside any struck text.
import { expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { DocxEditor, type DocxEditorServerRuntime } from '../../index.ts';
import { docx } from './support/docx.ts';

const STRUCK = docx(
  '<w:p><w:r><w:t xml:space="preserve">Head </w:t></w:r>' +
    '<w:del w:id="7" w:author="Carol" w:date="2026-03-26T11:00:00Z">' +
    '<w:sdt><w:sdtPr><w:id w:val="9"/><w:tag w:val="clause"/></w:sdtPr><w:sdtContent>' +
    '<w:r><w:delText>ClaXYZuse</w:delText></w:r></w:sdtContent></w:sdt></w:del>' +
    '<w:r><w:t xml:space="preserve"> tail</w:t></w:r></w:p>'
);

async function markup(r: DocxEditorServerRuntime): Promise<string> {
  return strFromU8(unzipSync(await r.save())['word/document.xml']!);
}

/** The deletion keeps only struck text: no live `w:t`, no nested insertion. */
function expectStruckOnly(xml: string): void {
  const deletion = /<w:del\b[^>]*>(.*?)<\/w:del>/.exec(xml)?.[1] ?? '';
  expect(deletion).toContain('<w:delText>ClaXYZuse</w:delText>');
  expect(deletion).not.toMatch(/<w:t[ >]|<w:ins\b/);
}

for (const tracking of ['Off', 'TrackMineOnly'] as const) {
  for (const location of ['Start', 'End', 'Replace'] as const) {
    test(`${tracking}: ContentControl.insertText(${location}) on a struck control refuses`, async () => {
      const r = await DocxEditor.createServer(STRUCK, { author: 'Bob' });
      try {
        const before = await markup(r);
        await r.run(async (c) => {
          c.document.changeTrackingMode = tracking;
          c.document.contentControls.getFirst().insertText('W', location);
          await expect(c.sync()).rejects.toMatchObject({
            code: 'NotImplemented',
            debugInfo: { innerError: { code: 'edit.revision-unsupported' } },
          });
        });
        expect(await markup(r)).toBe(before);
      } finally {
        r.dispose();
      }
    });
  }

  test(`${tracking}: ContentControl.setValue on a struck control refuses`, async () => {
    const r = await DocxEditor.createServer(STRUCK, { author: 'Bob' });
    try {
      const before = await markup(r);
      await r.run(async (c) => {
        c.document.changeTrackingMode = tracking;
        c.document.contentControls.getFirst().setValue({ kind: 'text', text: 'W' });
        await expect(c.sync()).rejects.toMatchObject({
          code: 'NotImplemented',
          debugInfo: { innerError: { code: 'edit.revision-unsupported' } },
        });
      });
      expect(await markup(r)).toBe(before);
    } finally {
      r.dispose();
    }
  });

  test(`${tracking}: Range.insertText inside the struck words lands after the deletion`, async () => {
    const r = await DocxEditor.createServer(STRUCK, { author: 'Bob' });
    try {
      await r.run(async (c) => {
        c.document.changeTrackingMode = tracking;
        c.document.body.search('XYZ').getFirst().insertText('W', 'End');
        await c.sync();
      });
      const xml = await markup(r);
      expectStruckOnly(xml);
      expect(xml).toMatch(
        tracking === 'Off'
          ? /<\/w:del><w:r><w:t>W/
          : /<\/w:del><w:ins [^>]*w:author="Bob"[^>]*><w:r><w:t>W/
      );
    } finally {
      r.dispose();
    }
  });
}
