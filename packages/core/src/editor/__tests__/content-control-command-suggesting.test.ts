// A content control value set by a command in suggesting mode is a suggestion.
//
// `exec({ type: 'setContentControlValue' })` replaced the value with no tracked change, while the
// control's own menu struck the old value (`w:del`, ECMA-376 Part 1 §17.13.5.14) and inserted the
// new one (`w:ins`, §17.13.5.18). Both go through one write now, and `can` answers for it.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { docx, paragraph } from './paginated-surface-fixtures.ts';
import { stubReviewModule } from './review-test-module.ts';
import { PART_OF_STORY, caretInControl, openStory, savedParts } from './story-parity-harness.ts';
import { STORIES_WITH_CONTROL } from './story-parity-fixture.ts';

const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const control = (properties: string, content: string) =>
  `<w:sdt><w:sdtPr>${properties}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const ITEMS =
  '<w:listItem w:displayText="One" w:value="1"/><w:listItem w:displayText="Two" w:value="2"/>';
const inLine = (properties: string, shown: string) =>
  `<w:p>${control(properties, run(shown))}</w:p>`;

/** Each control type with the value to set, and the text it shows before and after. */
const CONTROLS = {
  text: { body: inLine('<w:text/>', 'Old'), value: 'New', from: 'Old', to: 'New' },
  dropdown: {
    body: inLine(`<w:dropDownList w:lastValue="1">${ITEMS}</w:dropDownList>`, 'One'),
    value: '2',
    from: 'One',
    to: 'Two',
  },
  combo: {
    body: inLine(`<w:comboBox>${ITEMS}</w:comboBox>`, 'One'),
    value: 'Three',
    from: 'One',
    to: 'Three',
  },
  date: {
    body: inLine(
      '<w:date w:fullDate="2026-01-02T00:00:00Z"><w:dateFormat w:val="yyyy-MM-dd"/></w:date>',
      '2026-01-02'
    ),
    value: '2026-03-04',
    from: '2026-01-02',
    to: '2026-03-04',
  },
  checkbox: {
    body: inLine(
      `<w14:checkbox xmlns:w14="${W14}"><w14:checked w14:val="0"/>` +
        '<w14:checkedState w14:val="2612" w14:font="MS Gothic"/>' +
        '<w14:uncheckedState w14:val="2610" w14:font="MS Gothic"/></w14:checkbox>',
      '☐'
    ),
    value: '1',
    from: '☐',
    to: 'w:char="2612"',
  },
  'block text': {
    body: control('<w:text/>', paragraph('Old')),
    value: 'New',
    from: 'Old',
    to: 'New',
  },
} as const;

const editors: DocxEditorInstance[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
});

function mount(body: string): DocxEditorInstance {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({
    container,
    document: docx(body + paragraph('end')),
    author: 'Ada',
    modules: [stubReviewModule()],
  });
  editors.push(editor);
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  const point = { paragraphId, offset: 0 };
  editor.surface!.setSelection({ anchor: point, head: point });
  expect(editor.setEditingMode('suggesting').ok).toBe(true);
  return editor;
}

const xmlOf = async (editor: DocxEditorInstance): Promise<string> =>
  strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
/** What the control holds, so a value its properties list is not taken for the one it shows. */
const shownIn = (xml: string): string => xml.match(/<w:sdtContent>.*<\/w:sdtContent>/s)![0];
const withoutDates = (xml: string): string => xml.replace(/ w:date="[^"]*"/g, '');

describe('a value set by a command while suggesting', () => {
  for (const [kind, { body, value, from, to }] of Object.entries(CONTROLS)) {
    const command = { type: 'setContentControlValue', value } as const;

    test(`${kind}: strikes the old value and inserts the new one, as the control's menu does`, async () => {
      const editor = mount(body);
      expect(editor.can(command)).toEqual({ ok: true });
      expect(editor.exec(command)).toEqual({ ok: true, changed: true });
      const xml = await xmlOf(editor);
      expect(xml).toMatch(/<w:del [^>]*w:author="Ada"/);
      expect(xml).toMatch(/<w:ins [^>]*w:author="Ada"/);
      expect(xml.match(/<w:del .*?<\/w:del>/s)?.[0]).toContain(from);
      expect(xml.match(/<w:ins .*?<\/w:ins>/s)?.[0]).toContain(to);

      const menu = mount(body);
      const id = menu.surface!.contentControls.atCaret()!.id;
      expect(menu.surface!.contentControls.setValue(id, value)).toBe(true);
      expect(withoutDates(xml)).toBe(withoutDates(await xmlOf(menu)));
    });

    test(`${kind}: undo and reject restore the document, and accept keeps the value`, async () => {
      const editor = mount(body);
      const before = await xmlOf(editor);
      editor.exec(command);
      const suggested = await xmlOf(editor);
      expect(editor.exec({ type: 'undo' })).toEqual({ ok: true, changed: true });
      expect(await xmlOf(editor)).toBe(before);
      expect(editor.exec({ type: 'redo' })).toEqual({ ok: true, changed: true });
      expect(await xmlOf(editor)).toBe(suggested);

      const { session } = editor.surface!;
      expect(session.applyTreeOps([{ op: 'rejectAllRevisions' }]).committed).toBe(true);
      const rejected = await xmlOf(editor);
      expect(shownIn(rejected)).toBe(shownIn(before));
      expect(rejected).not.toContain('Ada');

      expect(editor.exec(command)).toEqual({ ok: true, changed: true });
      expect(session.applyTreeOps([{ op: 'acceptAllRevisions' }]).committed).toBe(true);
      const accepted = await xmlOf(editor);
      expect(shownIn(accepted)).toContain(to);
      expect(shownIn(accepted)).not.toContain(from);
      expect(accepted).not.toContain('Ada');
    });
  }

  test('editing mode still writes the value directly', async () => {
    const editor = mount(CONTROLS.text.body);
    editor.setEditingMode('editing');
    expect(editor.exec({ type: 'setContentControlValue', value: 'New' })).toEqual({
      ok: true,
      changed: true,
    });
    const xml = await xmlOf(editor);
    expect(xml).toContain('New');
    expect(xml).not.toContain('<w:ins');
    expect(xml).not.toContain('<w:del');
  });

  for (const story of STORIES_WITH_CONTROL)
    test(`suggests in the ${story}, and only there`, async () => {
      const open = openStory(story);
      try {
        caretInControl(open);
        open.surface.setEditingMode('suggest');
        expect(open.editor.exec({ type: 'setContentControlValue', value: 'REPLACED' })).toEqual({
          ok: true,
          changed: true,
        });
        for (const [part, xml] of await savedParts(open)) {
          const written = part === PART_OF_STORY[story];
          expect([part, xml.includes('REPLACED')]).toEqual([part, written]);
          if (written) expect(xml).toMatch(/<w:ins [^>]*w:author="Parity".*?REPLACED/s);
        }
      } finally {
        open.destroy();
      }
    });
});

describe('a value that suggesting cannot take', () => {
  test('with no author, `can` and `exec` say why and nothing is written', async () => {
    const editor = mount(CONTROLS.text.body);
    editor.setAuthor('');
    const before = await xmlOf(editor);
    for (const command of [
      { type: 'setContentControlValue', value: 'New' },
      { type: 'removeContentControl' },
      { type: 'insertContentControl', subtype: 'plainText' },
    ] as const) {
      const refusal = {
        ok: false,
        code: 'invalidArgs',
        reason: 'suggesting needs an author before it can propose a change',
      } as const;
      expect(editor.can(command)).toEqual(refusal);
      expect(editor.exec(command)).toEqual(refusal);
    }
    expect(await xmlOf(editor)).toBe(before);
  });

  for (const [name, body, reason] of [
    // `w:temporary` (§17.5.2.43) removes the control with the first edit.
    [
      'a control that goes when it is filled in',
      inLine('<w:temporary/><w:text/>', 'Old'),
      'suggesting cannot set a content control that is removed when it is filled in',
    ],
    [
      'a control around two paragraphs',
      control('', paragraph('Old') + paragraph('More')),
      'suggesting can set only a content control whose content is one paragraph or text in one',
    ],
    [
      'a control around a table cell',
      `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr>${control('', `<w:tc><w:tcPr/>${paragraph('Old')}</w:tc>`)}</w:tr></w:tbl>`,
      'suggesting can set only a content control whose content is one paragraph or text in one',
    ],
  ] as const)
    test(`${name} is refused by both, and takes the value in editing mode`, async () => {
      const editor = mount(body);
      const command = { type: 'setContentControlValue', value: 'New' } as const;
      const before = await xmlOf(editor);
      const refusal = {
        ok: false,
        code: 'unsupported',
        reason,
      } as const;
      expect(editor.can(command)).toEqual(refusal);
      expect(editor.exec(command)).toEqual(refusal);
      expect(await xmlOf(editor)).toBe(before);
      editor.setEditingMode('editing');
      expect(editor.can(command)).toEqual({ ok: true });
      expect(editor.exec(command)).toEqual({ ok: true, changed: true });
    });

  test('a value the control cannot hold is refused for that, not for the mode', async () => {
    const list = `<w:temporary/><w:dropDownList>${ITEMS}</w:dropDownList>`;
    const editor = mount(inLine(list, 'One'));
    const command = { type: 'setContentControlValue', value: 'missing' } as const;
    const suggesting = editor.can(command);
    editor.setEditingMode('editing');
    expect(suggesting).toEqual(editor.can(command));
    expect(suggesting).toMatchObject({ ok: false, code: 'invalidArgs' });
  });
});

const MARKS_AROUND = {
  'a bookmark': ['<w:bookmarkStart w:id="7" w:name="b"/>', '<w:bookmarkEnd w:id="7"/>'],
  'a proofing mark': ['<w:proofErr w:type="spellStart"/>', '<w:proofErr w:type="spellEnd"/>'],
} as const;
test.each(Object.entries(MARKS_AROUND))(
  '%s around the one paragraph of a control does not refuse the value',
  async (_, [start, end]) => {
    const marked = start + paragraph('Old') + end;
    for (const op of ['acceptAllRevisions', 'rejectAllRevisions'] as const) {
      const editor = mount(control('<w:text/>', marked));
      const before = await xmlOf(editor);
      const command = { type: 'setContentControlValue', value: 'New' } as const;
      expect(editor.can(command)).toEqual({ ok: true });
      expect(editor.exec(command)).toEqual({ ok: true, changed: true });
      expect(editor.surface!.session.applyTreeOps([{ op }]).committed).toBe(true);
      const decided = await xmlOf(editor);
      if (op === 'rejectAllRevisions') expect(decided).toBe(before);
      else expect(shownIn(decided)).toBe(shownIn(before).replace('Old', 'New'));
    }
  }
);
