// A run format toggle over a selection that reaches a generated table of contents.
//
// The TOC field result (§17.16.5.68) is read-only, so a format such as Bold (`w:b`, §17.3.2.1)
// skips its runs and writes the rest of the selection. The toggle state reads the same text
// the write changes: the read-only runs do not decide it. So the first press turns the other
// text bold, the toolbar shows Bold as on, and the second press turns it off again.

import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { docx } from './paginated-surface-fixtures.ts';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import type { EditorCommand } from '../../contracts/editor.ts';
import { toolbarCommandState } from '../toolbar-commands.ts';

const run = (s: string, rPr = '') =>
  `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}<w:t>${s}</w:t></w:r>`;
const begin =
  '<w:r><w:fldChar w:fldCharType="begin"/><w:instrText>TOC \\o "1-1" \\h</w:instrText><w:fldChar w:fldCharType="separate"/></w:r>';
const end = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
// 0 Before, 1-2 cached rows, 3 closing line, 4 After.
const BODY = `<w:p>${run('Before')}</w:p><w:p>${begin}${run('Entry 1')}</w:p><w:p>${run('Entry 2')}</w:p><w:p>${end}</w:p><w:p>${run('After')}</w:p>`;
// 0 "Before" + begin + row, 1 "Pg" + end mark + "Heading", 2 After: the field starts and ends mid-paragraph.
const INLINE = `<w:p>${run('Before')}${begin}${run('Entry 1')}</w:p><w:p>${run('Pg')}${end}${run('Heading')}</w:p><w:p>${run('After')}</w:p>`;

const editors: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

const MARKS: readonly { readonly command: EditorCommand; readonly element: string }[] = [
  { command: { type: 'toggleMark', mark: 'bold' }, element: 'b' },
  { command: { type: 'toggleMark', mark: 'italic' }, element: 'i' },
  { command: { type: 'toggleMark', mark: 'underline' }, element: 'u' },
  { command: { type: 'toggleMark', mark: 'strike' }, element: 'strike' },
];

function mount(body: string) {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: docx(body),
  });
  editors.push(editor);
  return { editor, surface: editor.surface! };
}

/** The saved `w:r` elements whose text is `text`. */
function runsOf(xml: string, text: string): string[] {
  return (xml.match(/<w:r\b[\s\S]*?<\/w:r>/g) ?? []).filter((r) => r.includes(`>${text}<`));
}
const on = (xml: string, text: string, element: string) =>
  runsOf(xml, text).every((r) =>
    new RegExp(`<w:${element}(?: w:val="(?:1|true|on|single)")?/>`).test(r)
  );

for (const { command, element } of MARKS) {
  test(`${element} over Select All with a TOC turns on, shows on, and turns off again`, () => {
    const { editor, surface } = mount(BODY);
    surface.selectAll();
    expect(editor.exec(command)).toMatchObject({ ok: true, changed: true });
    let xml = serializeOoxmlPart(surface.session.part());
    expect(on(xml, 'Before', element)).toBe(true);
    expect(on(xml, 'After', element)).toBe(true);
    // The generated rows are untouched.
    expect(runsOf(xml, 'Entry 1')[0]).not.toContain(`<w:${element}`);
    const slot = element === 'b' ? 'text.bold' : element === 'i' ? 'text.italic' : null;
    if (slot) expect(toolbarCommandState(editor, slot).active).toBe(true);

    expect(editor.exec(command)).toMatchObject({ ok: true, changed: true });
    xml = serializeOoxmlPart(surface.session.part());
    expect(on(xml, 'Before', element)).toBe(false);
    expect(on(xml, 'After', element)).toBe(false);
    if (slot) expect(toolbarCommandState(editor, slot).active).toBe(false);
  });
}

test('a field that starts and ends mid-paragraph: only its generated text is skipped', () => {
  const { editor, surface } = mount(INLINE);
  surface.selectAll();
  const bold = MARKS[0]!.command;
  expect(editor.exec(bold)).toMatchObject({ ok: true, changed: true });
  let xml = serializeOoxmlPart(surface.session.part());
  for (const text of ['Before', 'Heading', 'After']) expect(on(xml, text, 'b')).toBe(true);
  expect(runsOf(xml, 'Entry 1')[0]).not.toContain('<w:b');
  expect(toolbarCommandState(editor, 'text.bold').active).toBe(true);
  expect(editor.exec(bold)).toMatchObject({ ok: true, changed: true });
  xml = serializeOoxmlPart(surface.session.part());
  for (const text of ['Before', 'Heading', 'After']) expect(on(xml, text, 'b')).toBe(false);
});

test('bold generated rows do not decide the state of the other text', () => {
  // The rows are bold already; the other text is not, so the press turns it on.
  const body = `<w:p>${run('Before')}</w:p><w:p>${begin}${run('Entry 1', '<w:b/>')}</w:p><w:p>${end}</w:p><w:p>${run('After')}</w:p>`;
  const { editor, surface } = mount(body);
  surface.selectAll();
  expect(toolbarCommandState(editor, 'text.bold').active).toBe(false);
  expect(editor.exec(MARKS[0]!.command)).toMatchObject({ ok: true, changed: true });
  const xml = serializeOoxmlPart(surface.session.part());
  expect(on(xml, 'Before', 'b')).toBe(true);
  expect(on(xml, 'After', 'b')).toBe(true);
});

test('a selection only inside the generated rows still reads their state, and is refused', () => {
  const body = `<w:p>${run('Before')}</w:p><w:p>${begin}${run('Entry 1', '<w:b/>')}</w:p><w:p>${end}</w:p><w:p>${run('After')}</w:p>`;
  const { editor, surface } = mount(body);
  const ids = surface.session.paragraphIds();
  surface.setSelection({
    anchor: { paragraphId: ids[1]!, offset: 1 },
    head: { paragraphId: ids[1]!, offset: 5 },
  });
  expect(toolbarCommandState(editor, 'text.bold')).toMatchObject({ active: true, enabled: false });
});

test('one undo step brings the plain text back', () => {
  const { editor, surface } = mount(BODY);
  const before = serializeOoxmlPart(surface.session.part());
  surface.selectAll();
  editor.exec(MARKS[0]!.command);
  editor.exec({ type: 'undo' });
  expect(serializeOoxmlPart(surface.session.part())).toBe(before);
});

test('a simple TOC field (w:fldSimple) is skipped the same way', () => {
  const body =
    `<w:p>${run('Before')}</w:p>` +
    `<w:p><w:fldSimple w:instr=" TOC \\o &quot;1-1&quot; "><w:r><w:t>Entry</w:t></w:r></w:fldSimple></w:p>` +
    `<w:p>${run('After')}</w:p>`;
  const { editor, surface } = mount(body);
  surface.selectAll();
  const bold = MARKS[0]!.command;
  expect(editor.exec(bold)).toMatchObject({ ok: true, changed: true });
  expect(toolbarCommandState(editor, 'text.bold').active).toBe(true);
  expect(editor.exec(bold)).toMatchObject({ ok: true, changed: true });
  const xml = serializeOoxmlPart(surface.session.part());
  expect(on(xml, 'Before', 'b')).toBe(false);
  expect(on(xml, 'After', 'b')).toBe(false);
});

test('superscript over a selection with a TOC turns on and off', () => {
  const { editor, surface } = mount(BODY);
  surface.selectAll();
  const superscript: EditorCommand = { type: 'toggleMark', mark: 'superscript' };
  expect(editor.exec(superscript)).toMatchObject({ ok: true, changed: true });
  let xml = serializeOoxmlPart(surface.session.part());
  expect(runsOf(xml, 'Before')[0]).toContain('<w:vertAlign w:val="superscript"/>');
  expect(editor.exec(superscript)).toMatchObject({ ok: true, changed: true });
  xml = serializeOoxmlPart(surface.session.part());
  expect(runsOf(xml, 'Before')[0]).not.toContain('w:val="superscript"');
});

test('the font size the toolbar reads and steps is the size of the text it changes', () => {
  // Rows at 12 pt, other text at 11 pt: the box shows 11, and a step writes 12 there.
  const sized = (s: string) => run(s, '<w:sz w:val="22"/>');
  const body =
    `<w:p>${sized('Before')}</w:p><w:p>${begin}${run('Entry 1', '<w:sz w:val="24"/>')}</w:p>` +
    `<w:p>${end}</w:p><w:p>${sized('After')}</w:p>`;
  const { surface } = mount(body);
  surface.selectAll();
  expect(surface.formatting().fontSizeHalfPoints).toBe(22);
  surface.stepFontSize('increase');
  const xml = serializeOoxmlPart(surface.session.part());
  expect(runsOf(xml, 'Before')[0]).toContain('<w:sz w:val="24"/>');
  expect(runsOf(xml, 'Entry 1')[0]).toContain('<w:sz w:val="24"/>');
});
