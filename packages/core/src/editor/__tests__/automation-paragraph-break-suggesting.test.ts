// Paragraph breaks in a scripted write over an inline content control (`w:sdt`, CT_SdtRun,
// ECMA-376 Part 1, 17.5.2.31) while the editor is in suggesting mode and the runtime does not
// track. The planner plans the write untracked, and the editor then tracks it: its deletion is a
// strike, and the text lands after the struck words. The break check reads that tracked write.
// Text that lands in a control that keeps content refuses, so no control splits into two with
// one `w:id` (Part 1, 17.5.2.18). A whole prompt is struck, and its paragraphs follow it.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import type { AutomationBatchResponse, AutomationHost } from '../../automation/protocol.ts';
import { createBrowserAutomationHost } from '../automation-host.ts';
import { createDocxEditor } from '../docx-editor.ts';
import { beginEditorPreview } from '../editor-preview.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`
    ),
  });
}

/** A control that keeps its content, then text outside it. */
const CONTENT =
  '<w:p><w:sdt><w:sdtPr><w:id w:val="5"/></w:sdtPr><w:sdtContent><w:r><w:t>abcdefgh</w:t></w:r>' +
  '</w:sdtContent></w:sdt><w:r><w:t xml:space="preserve"> trailing words</w:t></w:r></w:p>';
/** A plain text control that shows its prompt (`w:showingPlcHdr`, `w:text`). */
const PROMPT =
  '<w:p><w:r><w:t xml:space="preserve">System: </w:t></w:r><w:sdt><w:sdtPr><w:id w:val="5"/>' +
  '<w:showingPlcHdr/><w:text/></w:sdtPr><w:sdtContent><w:r><w:t>Enter a system</w:t></w:r>' +
  '</w:sdtContent></w:sdt></w:p>';

const mounted: (() => void)[] = [];
afterEach(() => mounted.splice(0).forEach((cleanup) => cleanup()));

function suggesting(body: string) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: docx(body), author: 'Ada', fonts: [] });
  mounted.push(() => {
    editor.destroy();
    container.remove();
  });
  editor.surface!.setEditingMode('suggest');
  return editor;
}

/** Replaces the first match of `find` with `text`, untracked by the runtime. */
function replace(host: AutomationHost, find: string, text: string): AutomationBatchResponse {
  const [document] = host.execute({ operations: [{ op: 'getDocument' }] }).results;
  if (document?.status !== 'ok' || document.value.kind !== 'handle') throw new Error('document');
  const [body] = host.execute({
    operations: [{ op: 'getBody', document: document.value.handle }],
  }).results;
  if (body?.status !== 'ok' || body.value.kind !== 'handle') throw new Error('body');
  const [found] = host.execute({
    operations: [{ op: 'search', scope: { body: body.value.handle }, text: find }],
  }).results;
  if (found?.status !== 'ok' || found.value.kind !== 'spans') throw new Error('search');
  return host.execute({ operations: [{ op: 'replaceSpan', span: found.value.spans[0]!, text }] });
}

function refusalDetail(response: AutomationBatchResponse): string | undefined {
  for (const result of response.results) if (result.status === 'error') return result.error.detail;
  return undefined;
}

async function savedXml(editor: ReturnType<typeof suggesting>): Promise<string> {
  const part = unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!;
  return new TextDecoder().decode(part);
}

describe('in suggesting mode, a break in text written into a control that keeps content', () => {
  for (const [name, find] of [
    ['all of its content', 'abcdefgh'],
    ['its content but the last character', 'abcdefg'],
    ['the middle of its content', 'cde'],
    ['the end of its content', 'fgh'],
  ] as const)
    test(`refuses for ${name}`, async () => {
      const editor = suggesting(CONTENT);
      const before = await savedXml(editor);
      const response = replace(createBrowserAutomationHost(editor), find, 'A\nB');
      expect(response.ok).toBe(false);
      expect(refusalDetail(response)).toBe('indivisible-content');
      expect(await savedXml(editor)).toBe(before);
    });

  test('refuses in a preview over the editor', async () => {
    const editor = suggesting(CONTENT);
    const before = await savedXml(editor);
    const preview = beginEditorPreview(editor);
    if (!preview.ok) throw new Error(preview.reason);
    const response = replace(preview.fork.host, 'abcdefg', 'A\nB');
    preview.fork.end();
    expect(refusalDetail(response)).toBe('indivisible-content');
    expect(await savedXml(editor)).toBe(before);
  });
});

test('in suggesting mode, a replacement of a whole prompt strikes it and writes after it', async () => {
  const editor = suggesting(PROMPT);
  const response = replace(createBrowserAutomationHost(editor), 'Enter a system', 'A\nB');
  expect(response.ok).toBe(true);
  const xml = await savedXml(editor);
  expect(xml).toMatch(/<w:del [^>]*><w:sdt>/);
  expect(xml.match(/<w:sdt>/g)).toHaveLength(1);
  expect(editor.surface!.session.paragraphIds()).toHaveLength(2);
});
