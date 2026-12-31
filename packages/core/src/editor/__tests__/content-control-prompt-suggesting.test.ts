// A value suggested in a content control that shows its prompt.
//
// A deletion over such a control strikes the control whole, so the new value sat inside the
// deletion (`w:del`, ECMA-376 Part 1 §17.13.5.14) that removed the control: accepting the
// suggestion lost both. The prompt is struck from inside now, and a rejection shows it as the
// prompt again (`w:showingPlcHdr`, §17.5.2.39).

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { docx, paragraph } from './paginated-surface-fixtures.ts';
import { stubReviewModule } from './review-test-module.ts';

const PLAIN = '';
const STYLED = '<w:rPr><w:rStyle w:val="PlaceholderText"/></w:rPr>';
const run = (text: string, properties = PLAIN) =>
  `<w:r>${properties}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const prompted = (properties: string, content: string) =>
  `<w:sdt><w:sdtPr><w:showingPlcHdr/>${properties}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const ITEMS =
  '<w:listItem w:displayText="One" w:value="1"/><w:listItem w:displayText="Two" w:value="2"/>';

/** Each control type with the prompt of its type, the value to set, and the text it shows. */
const KINDS = {
  text: { properties: '<w:text/>', prompt: 'Click here to enter text.', value: 'A', shows: 'A' },
  richText: {
    properties: '<w:richText/>',
    prompt: 'Click here to enter text.',
    value: 'A',
    shows: 'A',
  },
  untyped: { properties: '', prompt: '     ', value: 'A', shows: 'A' },
  dropdown: {
    properties: `<w:dropDownList>${ITEMS}</w:dropDownList>`,
    prompt: 'Choose an item.',
    value: '2',
    shows: 'Two',
  },
  combo: {
    properties: `<w:comboBox>${ITEMS}</w:comboBox>`,
    prompt: 'Choose an item.',
    value: 'Other',
    shows: 'Other',
  },
  date: {
    properties: '<w:date><w:dateFormat w:val="yyyy-MM-dd"/></w:date>',
    prompt: 'Click here to enter a date.',
    value: '2026-03-04',
    shows: '2026-03-04',
  },
} as const;

const editors: DocxEditorInstance[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
});

/** Mount `body` in suggesting mode with the caret in the control at the start of the document. */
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
  const point = { paragraphId: editor.surface!.session.paragraphIds()[0]!, offset: 0 };
  editor.surface!.setSelection({ anchor: point, head: point });
  expect(editor.setEditingMode('suggesting').ok).toBe(true);
  return editor;
}

const xmlOf = async (editor: DocxEditorInstance): Promise<string> =>
  strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
const set = (editor: DocxEditorInstance, value: string) => {
  const command = { type: 'setContentControlValue', value } as const;
  expect(editor.can(command)).toEqual({ ok: true });
  expect(editor.exec(command)).toEqual({ ok: true, changed: true });
};
const decide = (editor: DocxEditorInstance, op: 'acceptAllRevisions' | 'rejectAllRevisions') =>
  expect(editor.surface!.session.applyTreeOps([{ op }]).committed).toBe(true);
/** The text left when every struck run is dropped. */
const proposedText = (xml: string): string =>
  xml.replace(/<w:del .*?<\/w:del>/gs, '').replace(/<[^>]*>/g, '');

const PLACES = {
  inline: (control: string) => `<w:p>${control}${run(' tail')}</w:p>`,
  block: (control: string) => control,
};

for (const [kind, { properties, prompt, value, shows }] of Object.entries(KINDS))
  for (const place of ['inline', 'block'] as const)
    for (const [face, runProperties] of [
      ['styled', STYLED],
      ['plain', PLAIN],
    ] as const)
      test(`${place} ${kind} with a ${face} prompt keeps the control in every decision`, async () => {
        const shown = run(prompt, runProperties);
        const body = PLACES[place](
          prompted(properties, place === 'block' ? `<w:p>${shown}</w:p>` : shown)
        );
        const editor = mount(body);
        const before = await xmlOf(editor);
        set(editor, value);
        const suggested = await xmlOf(editor);
        // The deletion holds the prompt alone, and the control holds both halves.
        const content = suggested.match(/<w:sdtContent>.*<\/w:sdtContent>/s)![0];
        expect(content).toContain(`${prompt}</w:delText>`);
        expect(content).toMatch(new RegExp(`<w:ins [^>]*>.*${shows}</w:t>.*</w:ins>`, 's'));
        expect(suggested).not.toContain('showingPlcHdr');

        expect(editor.exec({ type: 'undo' })).toEqual({ ok: true, changed: true });
        expect(await xmlOf(editor)).toBe(before);
        expect(editor.exec({ type: 'redo' })).toEqual({ ok: true, changed: true });
        expect(await xmlOf(editor)).toBe(suggested);

        decide(editor, 'rejectAllRevisions');
        const rejected = await xmlOf(editor);
        expect(rejected).toContain('<w:showingPlcHdr/>');
        expect(proposedText(rejected)).toBe(proposedText(before));

        set(editor, value);
        decide(editor, 'acceptAllRevisions');
        const accepted = await xmlOf(editor);
        expect(accepted).toContain('<w:sdt>');
        expect(accepted).not.toContain('showingPlcHdr');
        expect(accepted).toMatch(new RegExp(`<w:sdtContent>.*${shows}.*</w:sdtContent>`, 's'));
        expect(accepted).not.toContain(prompt);
      });

test('the control’s menu suggests over the prompt as the command does', async () => {
  const body = PLACES.inline(prompted('<w:text/>', run('Type here', STYLED)));
  const command = mount(body);
  set(command, 'New');
  const menu = mount(body);
  const id = menu.surface!.contentControls.atCaret()!.id;
  expect(menu.surface!.contentControls.setValue(id, 'New')).toBe(true);
  const withoutDates = (xml: string) => xml.replace(/ w:date="[^"]*"/g, '');
  expect(withoutDates(await xmlOf(menu))).toBe(withoutDates(await xmlOf(command)));
});

describe('a second value over a suggestion in a prompt', () => {
  const body = PLACES.inline(prompted('<w:text/>', run('Type here', STYLED)));

  test('by the same author replaces the first', async () => {
    const editor = mount(body);
    set(editor, 'First');
    set(editor, 'Second');
    const suggested = await xmlOf(editor);
    expect(suggested).not.toContain('First');
    expect(suggested.split('<w:del ')).toHaveLength(2);
    decide(editor, 'rejectAllRevisions');
    expect(await xmlOf(editor)).toContain('<w:showingPlcHdr/>');
    expect(proposedText(await xmlOf(editor))).toContain('Type here');
  });

  test('by another author stays beside it, and accept keeps the last', async () => {
    const editor = mount(body);
    set(editor, 'First');
    editor.setAuthor('Ben');
    set(editor, 'Second');
    const suggested = await xmlOf(editor);
    expect(suggested).toMatch(/<w:ins [^>]*w:author="Ada"/);
    expect(suggested).toMatch(/<w:ins [^>]*w:author="Ben"/);
    decide(editor, 'acceptAllRevisions');
    const accepted = await xmlOf(editor);
    expect(proposedText(accepted)).toBe('Second tailend');
    expect(accepted).toContain('<w:sdt>');
  });
});

describe('a control that is empty or holds a bookmark', () => {
  test('an empty inline control takes a suggestion', async () => {
    const editor = mount(PLACES.inline(prompted('<w:text/>', '')));
    set(editor, 'New');
    decide(editor, 'acceptAllRevisions');
    expect(proposedText(await xmlOf(editor))).toBe('New tailend');
    expect(await xmlOf(editor)).toContain('<w:sdt>');
  });

  const START = '<w:bookmarkStart w:id="7" w:name="field"/>';
  const END = '<w:bookmarkEnd w:id="7"/>';
  const bookmarked = {
    'a whole bookmark': (shown: string) =>
      PLACES.inline(prompted('<w:text/>', START + shown + END)),
    'the start of a bookmark': (shown: string) =>
      `<w:p>${prompted('<w:text/>', START + shown)}${run(' tail')}${END}</w:p>`,
    'the end of a bookmark': (shown: string) =>
      `<w:p>${START}${prompted('<w:text/>', shown + END)}${run(' tail')}</w:p>`,
  };
  for (const [name, body] of Object.entries(bookmarked))
    for (const flag of ['<w:showingPlcHdr/>', ''])
      test(`${name} stays once ${flag ? 'under a prompt' : 'under a value'}`, async () => {
        for (const op of ['acceptAllRevisions', 'rejectAllRevisions'] as const) {
          const editor = mount(body(run('Type here')).replace('<w:showingPlcHdr/>', flag));
          set(editor, 'New');
          const suggested = await xmlOf(editor);
          decide(editor, op);
          for (const xml of [suggested, await xmlOf(editor)]) {
            expect(xml.split('<w:bookmarkStart ')).toHaveLength(2);
            expect(xml.split('<w:bookmarkEnd ')).toHaveLength(2);
            // The bookmark still covers the value.
            const covered = xml.slice(
              xml.indexOf('<w:bookmarkStart'),
              xml.indexOf('<w:bookmarkEnd')
            );
            expect(covered).toContain(op === 'rejectAllRevisions' ? 'Type here' : 'New');
          }
        }
      });
});
