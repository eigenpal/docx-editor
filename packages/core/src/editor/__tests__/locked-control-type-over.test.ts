// Typing or pasting over the whole content of a `contentLocked` control replaces the control
// with the new text (issue #2402). Over part of it, the edit stays refused.
//
// `lock` (Locking Setting), ECMA-376 §17.5.2.23, `CT_Lock`; `ST_Lock`, §17.18.49: the content of a
// `contentLocked` control cannot be edited, and the control can be deleted in its entirety.
// `sdt` (Block-Level Structured Document Tag), §17.5.2.29, `CT_SdtBlock`; `sdt` (Inline-Level
// Structured Document Tag), §17.5.2.31, `CT_SdtRun`.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { stubReviewModule } from './review-test-module.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

function docx(body: string): Uint8Array {
  const main = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${main}"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const lock = (value: string) => `<w:sdtPr><w:lock w:val="${value}"/></w:sdtPr>`;
const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const editors: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
});

function mount(
  body: string,
  [fromParagraph, fromOffset]: [number, number],
  [toParagraph, toOffset]: [number, number],
  suggesting = false
): DocxEditorInstance {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: docx(body),
    author: 'Reviewer',
    modules: [stubReviewModule()],
  });
  editors.push(editor);
  if (suggesting) editor.exec({ type: 'setEditingMode', mode: 'suggesting' });
  const ids = editor.surface!.session.paragraphIds();
  editor.surface!.setSelection({
    anchor: { paragraphId: ids[fromParagraph]!, offset: fromOffset },
    head: { paragraphId: ids[toParagraph]!, offset: toOffset },
  });
  return editor;
}

/** The body as text, with `|` before each paragraph and `[` `]` around each control. */
async function shape(editor: DocxEditorInstance): Promise<string> {
  const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
  const body = xml.slice(xml.indexOf('<w:body>'), xml.indexOf('</w:body>'));
  // One pass over tags and text: control properties are skipped, and no markup survives.
  let out = '';
  let inProperties = 0;
  for (const [tag, close, name, text] of body.matchAll(/<(\/?)([\w:]+)[^>]*>|([^<]+)/g)) {
    if (text !== undefined) {
      if (inProperties === 0) out += text;
    } else if (name === 'w:sdtPr') {
      if (!tag.endsWith('/>')) inProperties += close ? -1 : 1;
    } else if (inProperties > 0) {
      continue;
    } else if (name === 'w:p' && !close) {
      out += '|';
    } else if (name === 'w:sdt') {
      out += close ? ']' : '[';
    }
  }
  return out;
}

const LOCKED = { ok: false, code: 'locked', reason: 'this content is locked' };
const OK = { ok: true, changed: true };

const sdt = (value: string | null, content: string) =>
  `<w:sdt>${value ? lock(value) : '<w:sdtPr/>'}<w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const block = (value: string, content = p('Inside')) => p('Lead') + sdt(value, content) + p('Tail');
const inline = (value: string) =>
  `<w:p><w:r><w:t xml:space="preserve">Before </w:t></w:r>${sdt(value, '<w:r><w:t>Locked</w:t></w:r>')}` +
  '<w:r><w:t xml:space="preserve"> after</w:t></w:r></w:p>' +
  p('Next');
const cell = (blocks: string) =>
  '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr>' +
  `<w:tc>${blocks}</w:tc><w:tc>${p('B1')}</w:tc></w:tr></w:tbl>${p('Tail')}`;

describe('typing over a whole contentLocked control', () => {
  const cases: Array<[string, string, [number, number], [number, number], string]> = [
    ['a block control', block('contentLocked'), [1, 0], [1, 6], '|Lead|X|Tail'],
    [
      'a block control of two paragraphs',
      block('contentLocked', p('One') + p('Two')),
      [1, 0],
      [2, 3],
      '|Lead|X|Tail',
    ],
    ['a block control with text before it', block('contentLocked'), [0, 2], [1, 6], '|LeX|Tail'],
    ['a block control with text after it', block('contentLocked'), [1, 0], [2, 2], '|Lead|Xil'],
    [
      'a block control that fills a cell',
      cell(sdt('contentLocked', p('Inside'))),
      [0, 0],
      [0, 6],
      '|X|B1|Tail',
    ],
    [
      'a block control in an unlocked control',
      block('', sdt('contentLocked', p('Inside'))).replace(
        '<w:sdtPr><w:lock w:val=""/></w:sdtPr>',
        '<w:sdtPr/>'
      ),
      [1, 0],
      [1, 6],
      '|Lead[|X]|Tail',
    ],
    [
      'a nested block control that fills a cell',
      cell(sdt(null, sdt('contentLocked', p('Inside')))),
      [0, 0],
      [0, 6],
      '[|X]|B1|Tail',
    ],
    ['an inline control', inline('contentLocked'), [0, 7], [0, 13], '|Before X after|Next'],
    [
      'an inline control with text before it',
      inline('contentLocked'),
      [0, 3],
      [0, 13],
      '|BefX after|Next',
    ],
    [
      'an inline control with text on both sides',
      inline('contentLocked'),
      [0, 3],
      [0, 16],
      '|BefXter|Next',
    ],
  ];
  for (const [name, body, from, to, expected] of cases) {
    test(`${name}: the control goes and the typed text takes its place`, async () => {
      const typed = mount(body, from, to);
      expect(typed.can({ type: 'insertText', text: 'X' })).toEqual({ ok: true });
      typed.surface!.type('X');
      expect(typed.surface!.state().lastRejection ?? null).toBeNull();
      expect(await shape(typed)).toBe(expected);

      const executed = mount(body, from, to);
      expect(executed.exec({ type: 'insertText', text: 'X' })).toEqual(OK);
      expect(await shape(executed)).toBe(expected);
    });
  }

  test('paste over the whole control replaces it, and undo brings it back', async () => {
    for (const command of [
      { type: 'pasteWithoutFormatting', text: 'P' },
      { type: 'paste', text: 'P' },
    ] as const) {
      const editor = mount(block('contentLocked'), [1, 0], [1, 6]);
      expect(editor.can(command)).toEqual({ ok: true });
      expect(editor.exec(command)).toEqual(OK);
      expect(await shape(editor)).toBe('|Lead|P|Tail');
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(await shape(editor)).toBe('|Lead[|Inside]|Tail');
      expect(editor.exec({ type: 'redo' }).ok).toBe(true);
      expect(await shape(editor)).toBe('|Lead|P|Tail');
    }
  });

  test('a replacement over part of the control stays refused', async () => {
    for (const [body, from, to] of [
      [block('contentLocked'), [1, 0], [1, 5]],
      [block('contentLocked'), [0, 2], [1, 3]],
      [inline('contentLocked'), [0, 8], [0, 13]],
      [inline('contentLocked'), [0, 3], [0, 10]],
    ] as Array<[string, [number, number], [number, number]]>) {
      const editor = mount(body, from, to);
      const before = await shape(editor);
      expect(editor.can({ type: 'insertText', text: 'X' })).toEqual(LOCKED);
      expect(editor.exec({ type: 'insertText', text: 'X' })).toEqual(LOCKED);
      editor.surface!.type('X');
      expect(await shape(editor)).toBe(before);
    }
  });

  test('sdtContentLocked refuses, and sdtLocked keeps the control around the typed text', async () => {
    const both = mount(block('sdtContentLocked'), [1, 0], [1, 6]);
    expect(both.exec({ type: 'insertText', text: 'X' })).toEqual(LOCKED);
    expect(await shape(both)).toBe('|Lead[|Inside]|Tail');
    const kept = mount(block('sdtLocked'), [1, 0], [1, 6]);
    expect(kept.exec({ type: 'insertText', text: 'X' })).toEqual(OK);
    expect(await shape(kept)).toBe('|Lead[|X]|Tail');
  });

  test('a suggestion over a whole block control is refused with the lock as the reason', async () => {
    const editor = mount(block('contentLocked'), [1, 0], [1, 6], true);
    expect(editor.can({ type: 'insertText', text: 'X' })).toEqual(LOCKED);
    expect(editor.exec({ type: 'insertText', text: 'X' })).toEqual(LOCKED);
    expect(await shape(editor)).toBe('|Lead[|Inside]|Tail');
  });

  test('a suggestion over a whole inline control strikes it and inserts the typed text', async () => {
    const editor = mount(inline('contentLocked'), [0, 7], [0, 13], true);
    expect(editor.can({ type: 'insertText', text: 'X' })).toEqual({ ok: true });
    expect(editor.exec({ type: 'insertText', text: 'X' })).toEqual(OK);
    const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
    expect(xml).toMatch(/<w:del [^>]*><w:sdt>.*<w:delText>Locked<\/w:delText>.*<\/w:sdt><\/w:del>/);
    expect(xml).toMatch(/<w:ins [^>]*><w:r><w:t>X<\/w:t><\/w:r><\/w:ins>/);
  });

  test('Enter over the whole control stays refused, as other insertions do', async () => {
    const editor = mount(block('contentLocked'), [1, 0], [1, 6]);
    expect(editor.can({ type: 'splitParagraph' })).toEqual(LOCKED);
    editor.surface!.splitParagraph();
    expect(await shape(editor)).toBe('|Lead[|Inside]|Tail');
  });
});

describe('the deletion keys over a locked control inside an unlocked control', () => {
  // Backspace and Delete keep the unlocked control, emptied, and take the locked control whole.
  const nested = (content: string) => sdt(null, sdt('contentLocked', content));
  for (const key of ['deleteBackward', 'deleteForward'] as const) {
    test(`${key} in a cell and in the body`, async () => {
      const inCell = mount(cell(nested(p('Inside'))), [0, 0], [0, 6]);
      inCell.surface![key]();
      expect(inCell.surface!.state().lastRejection ?? null).toBeNull();
      expect(await shape(inCell)).toBe('[|]|B1|Tail');
      const inBody = mount(p('Lead') + nested(p('One') + p('Two')) + p('Tail'), [1, 0], [2, 3]);
      inBody.surface![key]();
      expect(await shape(inBody)).toBe('|Lead[||]|Tail');
      inBody.surface!.type('New');
      expect(await shape(inBody)).toBe('|Lead[|New|]|Tail');
    });
  }
});
