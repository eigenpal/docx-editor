import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

// A suggesting-mode deletion the store refuses says why in a sentence, and reports the public
// code that names the cause: a nesting limit, or a tracked change inside a locked control.
//
// `sdt` (Inline-Level Structured Document Tag), ECMA-376 §17.5.2.31, `CT_SdtRun`; `lock`,
// §17.5.2.23, `CT_Lock`; `ins` (Inserted Run Content), §17.13.5.18, `CT_RunTrackChange`.

import { afterEach, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import type { EditorRefusalEvent } from '../../contracts/editor.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { STORE_REJECTION_REASONS } from '../command-protection.ts';
import { stubReviewModule } from './review-test-module.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
/** "x " then "abcd" inside 31 nested smart tags, then " y". */
const DEEP = `<w:p>${run('x ')}${'<w:smartTag>'.repeat(31)}${run('abcd')}${'</w:smartTag>'.repeat(31)}${run(' y')}</w:p>`;
/** "x " then a locked control around "AB" and another author's insertion "CD", then " y". */
const REVISED =
  `<w:p>${run('x ')}<w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>` +
  `${run('AB')}<w:ins w:id="9" w:author="Peer" w:date="2026-01-01T00:00:00Z">${run('CD')}</w:ins>` +
  `</w:sdtContent></w:sdt>${run(' y')}</w:p>`;

const editors: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
});

function refuse(body: string, from: number, to: number) {
  const container = document.createElement('div');
  document.body.append(container);
  const codes: string[] = [];
  const editor = createDocxEditor({
    container,
    document: docx(body),
    author: 'Reviewer',
    modules: [stubReviewModule()],
  });
  editors.push(editor);
  const refusals: EditorRefusalEvent[] = [];
  editor.on('refusal', (event) => refusals.push(event));
  editor.on('diagnostic', (event) => {
    if (event.kind === 'edit.rejected') codes.push(event.code);
  });
  editor.exec({ type: 'setEditingMode', mode: 'suggesting' });
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
  const before = editor.surface!.session.bodyText();
  container
    .querySelector<HTMLElement>('.docx-pages')!
    .dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true })
    );
  expect(editor.surface!.session.bodyText()).toBe(before);
  return { rejection: editor.snapshot().lastRejection, codes, refusals };
}

test('a deletion past the inline nesting limit says so and reports the resource limit', () => {
  const sentence = STORE_REJECTION_REASONS['resource-limit'];
  expect(refuse(DEEP, 3, 5)).toEqual({
    rejection: sentence,
    codes: ['edit.resource-limit'],
    refusals: [{ reason: sentence!, source: 'input' }],
  });
});

test('a deletion of a locked control holding a tracked change reports the revision rule', () => {
  // The locked control sets a write lock, whose notice already speaks for the selection.
  expect(refuse(REVISED, 1, 7)).toEqual({
    rejection: STORE_REJECTION_REASONS['unsupported-revision'],
    codes: ['edit.revision-unsupported'],
    refusals: [],
  });
});
