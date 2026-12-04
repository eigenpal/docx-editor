// A deletion that holds the whole content of a `contentLocked` control removes the control and
// the other selected text, for inline and block-level controls (issue #2344).
//
// `lock` (Locking Setting), ECMA-376 §17.5.2.23, `CT_Lock`; `ST_Lock`, §17.18.49:
// `contentLocked` lets the control be deleted in its entirety, but only entirely.
// `sdt` (Block-Level Structured Document Tag), §17.5.2.29, `CT_SdtBlock`; `sdt`
// (Inline-Level Structured Document Tag), §17.5.2.31, `CT_SdtRun`.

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
// Paragraph 1: "Before" is offsets 0-6, the control holds 6-18, " after" holds 18-24.
const inline = (value = 'contentLocked') =>
  p('Source') +
  `<w:p><w:r><w:t>Before</w:t></w:r><w:sdt>${lock(value)}<w:sdtContent>` +
  '<w:r><w:t>Locked words</w:t></w:r></w:sdtContent></w:sdt>' +
  '<w:r><w:t xml:space="preserve"> after</w:t></w:r></w:p>';
// Paragraph 1 is the whole content of a block-level control.
const block = (value = 'contentLocked', content = p('Locked block')) =>
  p('Source') +
  `<w:sdt>${lock(value)}<w:sdtContent>${content}</w:sdtContent></w:sdt>` +
  p('Tail text');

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

describe('an inline contentLocked control', () => {
  const cases: Array<[string, [number, number], [number, number], string]> = [
    ['text before and the whole control', [1, 3], [1, 18], '|Source|Bef after'],
    ['the whole control and text after', [1, 6], [1, 21], '|Source|Beforeter'],
    ['text on both sides', [1, 3], [1, 21], '|Source|Befter'],
    ['the whole paragraph', [1, 0], [1, 24], '|Source|'],
    ['text from the paragraph before', [0, 3], [1, 18], '|Sou| after'],
  ];
  for (const [name, from, to, expected] of cases) {
    test(`a deletion of ${name} removes it`, async () => {
      for (const type of ['deleteText', 'cut'] as const) {
        const editor = mount(inline(), from, to);
        expect(editor.can({ type })).toEqual({ ok: true });
        expect(editor.exec({ type })).toEqual({ ok: true, changed: true });
        expect(await shape(editor)).toBe(expected);
      }
    });
  }

  test('one undo brings the control and the text back', async () => {
    const editor = mount(inline(), [1, 3], [1, 18]);
    editor.exec({ type: 'deleteText' });
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(await shape(editor)).toBe('|Source|Before[Locked words] after');
  });

  test('a deletion of part of the control is refused as a whole', async () => {
    const editor = mount(inline(), [1, 3], [1, 13]);
    expect(editor.can({ type: 'deleteText' })).toEqual(LOCKED);
    expect(editor.exec({ type: 'deleteText' })).toEqual(LOCKED);
    expect(await shape(editor)).toBe('|Source|Before[Locked words] after');
  });

  test('an sdtContentLocked control stays, with the lock as the reason', async () => {
    const editor = mount(inline('sdtContentLocked'), [1, 3], [1, 18]);
    expect(editor.can({ type: 'deleteText' })).toEqual(LOCKED);
    expect(editor.exec({ type: 'deleteText' })).toEqual(LOCKED);
  });
});

describe('a block-level contentLocked control', () => {
  const cases: Array<[string, [number, number], [number, number], string]> = [
    ['all of its text', [1, 0], [1, 12], '|Source|Tail text'],
    ['text before and all of it', [0, 3], [1, 12], '|Sou|Tail text'],
    ['text on both sides', [0, 3], [2, 4], '|Sou| text'],
  ];
  for (const [name, from, to, expected] of cases) {
    test(`a deletion of ${name} removes it`, async () => {
      for (const type of ['deleteText', 'cut'] as const) {
        const editor = mount(block(), from, to);
        expect(editor.can({ type })).toEqual({ ok: true });
        expect(editor.exec({ type })).toEqual({ ok: true, changed: true });
        expect(await shape(editor)).toBe(expected);
      }
    });
  }

  test('a control with several paragraphs goes whole', async () => {
    const editor = mount(block('contentLocked', p('One') + p('Two')), [1, 0], [2, 3]);
    expect(editor.exec({ type: 'deleteText' })).toEqual({ ok: true, changed: true });
    expect(await shape(editor)).toBe('|Source|Tail text');
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(await shape(editor)).toBe('|Source[|One|Two]|Tail text');
  });

  test('a deletion of part of the control is refused as a whole', async () => {
    const editor = mount(block('contentLocked', p('One') + p('Two')), [0, 3], [1, 3]);
    expect(editor.can({ type: 'deleteText' })).toEqual(LOCKED);
    expect(editor.exec({ type: 'deleteText' })).toEqual(LOCKED);
  });

  test('an sdtContentLocked control stays, with the lock as the reason', async () => {
    const editor = mount(block('sdtContentLocked'), [0, 3], [2, 4]);
    expect(editor.can({ type: 'deleteText' })).toEqual(LOCKED);
    expect(editor.exec({ type: 'deleteText' })).toEqual(LOCKED);
    expect(await shape(editor)).toBe('|Source[|Locked block]|Tail text');
  });

  test('a control that holds a control that cannot be removed stays', async () => {
    const nested =
      `<w:p><w:sdt>${lock('sdtLocked')}<w:sdtContent><w:r><w:t>Kept</w:t></w:r>` +
      '</w:sdtContent></w:sdt></w:p>';
    const editor = mount(block('contentLocked', nested), [0, 3], [2, 4]);
    expect(editor.can({ type: 'deleteText' })).toEqual(LOCKED);
    expect(editor.exec({ type: 'deleteText' })).toEqual(LOCKED);
  });

  test('a control that fills a table cell goes, and the cell keeps an empty paragraph', async () => {
    // A cell holds at least one block-level element (CT_Tc, §17.4.65).
    const cell = (controls: string, extra = '') =>
      '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr>' +
      `<w:tc>${controls}${extra}</w:tc><w:tc>${p('B1')}</w:tc></w:tr></w:tbl>${p('Tail')}`;
    const locked = (text: string) =>
      `<w:sdt>${lock('contentLocked')}<w:sdtContent>${p(text)}</w:sdtContent></w:sdt>`;
    for (const type of ['deleteText', 'cut'] as const) {
      const alone = mount(cell(locked('Cell lock')), [0, 0], [0, 9]);
      expect(alone.can({ type })).toEqual({ ok: true });
      expect(alone.exec({ type })).toEqual({ ok: true, changed: true });
      expect(await shape(alone)).toBe('||B1|Tail');
      // The caret stays in the cell, so typing fills it.
      expect(alone.exec({ type: 'insertText', text: 'New' })).toEqual({ ok: true, changed: true });
      expect(await shape(alone)).toBe('|New|B1|Tail');
      expect(alone.exec({ type: 'undo' }).ok).toBe(true);
      expect(alone.exec({ type: 'undo' }).ok).toBe(true);
      expect(await shape(alone)).toBe('[|Cell lock]|B1|Tail');
    }
    // Two controls that are all the cell holds: one empty paragraph stays.
    const pair = mount(cell(locked('One') + locked('Two')), [0, 0], [1, 3]);
    expect(pair.exec({ type: 'deleteText' })).toEqual({ ok: true, changed: true });
    expect(await shape(pair)).toBe('||B1|Tail');
    // With another block in the cell, the control goes whole and adds nothing.
    const shared = mount(cell(locked('Cell lock'), p('Kept')), [0, 0], [0, 9]);
    expect(shared.exec({ type: 'deleteText' })).toEqual({ ok: true, changed: true });
    expect(await shape(shared)).toBe('|Kept|B1|Tail');
  });

  test('a control inside an unlocked control it fills goes, and the unlocked control stays empty', async () => {
    // The deletion holds both ends inside the unlocked control, so that control stays with an
    // empty paragraph to type into, in a cell and in the body (§17.5.2.29). Only the locked
    // control goes, whole (`ST_Lock`, §17.18.49). Cut keeps the outer control too: with a locked
    // control inside, it deletes as Delete does.
    const nested = (content: string) =>
      `<w:sdt><w:sdtPr/><w:sdtContent><w:sdt>${lock('contentLocked')}<w:sdtContent>` +
      `${content}</w:sdtContent></w:sdt></w:sdtContent></w:sdt>`;
    const cell = (blocks: string) =>
      '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr>' +
      `<w:tc>${blocks}</w:tc><w:tc>${p('B1')}</w:tc></w:tr></w:tbl>${p('Tail')}`;
    for (const type of ['deleteText', 'cut'] as const) {
      const alone = mount(cell(nested(p('Inside'))), [0, 0], [0, 6]);
      expect(alone.can({ type })).toEqual({ ok: true });
      expect(alone.exec({ type })).toEqual({ ok: true, changed: true });
      expect(await shape(alone)).toBe('[|]|B1|Tail');
      expect(alone.exec({ type: 'insertText', text: 'New' })).toEqual({ ok: true, changed: true });
      expect(await shape(alone)).toBe('[|New]|B1|Tail');
      expect(alone.exec({ type: 'undo' }).ok).toBe(true);
      expect(alone.exec({ type: 'undo' }).ok).toBe(true);
      expect(await shape(alone)).toBe('[[|Inside]]|B1|Tail');
    }
    const two = mount(cell(nested(p('One') + p('Two'))), [0, 0], [1, 3]);
    expect(two.exec({ type: 'deleteText' })).toEqual({ ok: true, changed: true });
    expect(await shape(two)).toBe('[||]|B1|Tail');
    const kept = mount(cell(nested(p('Inside')) + p('Kept')), [0, 0], [0, 6]);
    expect(kept.exec({ type: 'deleteText' })).toEqual({ ok: true, changed: true });
    expect(await shape(kept)).toBe('[|]|Kept|B1|Tail');
    const body = mount(p('Lead') + nested(p('Inside')) + p('Tail'), [1, 0], [1, 6]);
    expect(body.exec({ type: 'deleteText' })).toEqual({ ok: true, changed: true });
    expect(await shape(body)).toBe('|Lead[|]|Tail');
  });

  test('a suggestion over the control is refused with the lock as the reason', async () => {
    const editor = mount(block(), [0, 3], [2, 4], true);
    expect(editor.can({ type: 'deleteText' })).toEqual(LOCKED);
    expect(editor.exec({ type: 'deleteText' })).toEqual(LOCKED);
    expect(await shape(editor)).toBe('|Source[|Locked block]|Tail text');
  });
});
