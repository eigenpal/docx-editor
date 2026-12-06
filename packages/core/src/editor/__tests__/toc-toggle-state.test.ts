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
import { strToU8, zipSync } from 'fflate';
import { everyStoryOrder, spansInSelection } from '@docx-editor.dev/core/layout';
import { runPropertyEdits } from '../../store/store/direct-properties.ts';
import { opTouchesTocRange, tocHoldsSpan } from '../surface-toc-ranges.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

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

// A row the editor's own refresh writes: entry text, an absolute position tab (`w:ptab`,
// §17.3.3.23) with a dot leader, and a PAGEREF field (§17.16.5.45) for the page. The ptab
// takes no model offset, so its layout span is zero-width.
const ptab = '<w:r><w:ptab w:relativeTo="margin" w:alignment="right" w:leader="dot"/></w:r>';
const tab = '<w:r><w:tab/></w:r>';
const pageRef = (anchor: string, page: string) =>
  `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGEREF ${anchor} \\h </w:instrText></w:r>` +
  `<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>${page}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
const tocRow = (text: string, k: number, separator: string) =>
  `<w:hyperlink w:anchor="_Toc${k}">${run(text)}${separator}${pageRef(`_Toc${k}`, String(k + 1))}</w:hyperlink>`;
/** Rows in their own paragraphs; the first holds the field's begin, the last its end. */
function tocWithRows(separators: readonly string[]): string {
  const rows = separators.map((separator, k) => tocRow(`Entry ${k}`, k, separator));
  return rows
    .map((row, k) => {
      const first = k === 0 ? begin : '';
      const last = k === rows.length - 1 ? end : '';
      return `<w:p><w:pPr><w:pStyle w:val="TOC1"/></w:pPr>${first}${row}${last}</w:p>`;
    })
    .join('');
}

function expectToggleOnAndOff(body: string | Uint8Array, refresh = false) {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: typeof body === 'string' ? docx(body) : body,
  });
  editors.push(editor);
  const surface = editor.surface!;
  if (refresh) {
    expect(editor.exec({ type: 'refreshToc', mode: 'entire' })).toEqual({
      ok: true,
      changed: true,
    });
    // The refresh writes absolute position tabs; the test covers that shape.
    expect(serializeOoxmlPart(surface.session.part())).toContain('<w:ptab ');
  }
  surface.selectAll();
  const bold = MARKS[0]!.command;
  expect(editor.exec(bold)).toMatchObject({ ok: true, changed: true });
  let xml = serializeOoxmlPart(surface.session.part());
  expect(on(xml, 'Before', 'b')).toBe(true);
  expect(on(xml, 'After', 'b')).toBe(true);
  expect(toolbarCommandState(editor, 'text.bold').active).toBe(true);
  expect(surface.formatting().bold).toBe(true);
  expect(editor.exec(bold)).toMatchObject({ ok: true, changed: true });
  xml = serializeOoxmlPart(surface.session.part());
  expect(on(xml, 'Before', 'b')).toBe(false);
  expect(on(xml, 'After', 'b')).toBe(false);
  expect(toolbarCommandState(editor, 'text.bold').active).toBe(false);
  return xml;
}

test('rows with an absolute position tab before the page number toggle on and off', () => {
  const xml = expectToggleOnAndOff(
    `<w:p>${run('Before')}</w:p>${tocWithRows([ptab, ptab, ptab])}<w:p>${run('After')}</w:p>`
  );
  expect(runsOf(xml, 'Entry 1')[0]).not.toContain('<w:b');
});

test('rows that mix absolute position tabs and ordinary tabs toggle on and off', () => {
  expectToggleOnAndOff(
    `<w:p>${run('Before')}</w:p>${tocWithRows([tab, ptab, tab, ptab])}<w:p>${run('After')}</w:p>`
  );
});

test('a field that begins after text in a row with an absolute position tab', () => {
  const body =
    `<w:p>${run('Before')}${begin}${tocRow('Entry 0', 0, ptab)}</w:p>` +
    `<w:p>${tocRow('Entry 1', 1, ptab)}${end}${run('Heading')}</w:p><w:p>${run('After')}</w:p>`;
  const xml = expectToggleOnAndOff(body);
  expect(on(xml, 'Heading', 'b')).toBe(false);
});

test('ordinary text with an absolute position tab toggles on and off', () => {
  // The tab holds no text, so no format write reaches it; the toggle reads the text around it.
  expectToggleOnAndOff(`<w:p>${run('Before')}${ptab}${run('After')}</w:p>`);
});

const STYLED = (body: string) =>
  zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
    ),
    'word/_rels/document.xml.rels': strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'
    ),
    'word/styles.xml': strToU8(
      `<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style>` +
        '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style></w:styles>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`
    ),
  });
const heading = (text: string) =>
  `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${run(text)}</w:p>`;

test('a TOC after the editor refreshes it toggles on and off', () => {
  const stale =
    `<w:p>${run('Before')}</w:p>` +
    `<w:p>${begin}</w:p><w:p>${run('Old cached entry')}</w:p><w:p>${end}</w:p>` +
    heading('Introduction') +
    heading('Details') +
    heading('Summary') +
    `<w:p>${run('After')}</w:p>`;
  const xml = expectToggleOnAndOff(STYLED(stale), true);
  // The refreshed rows stay as the refresh wrote them; the headings change.
  expect(xml.match(/<w:hyperlink [\s\S]*?<\/w:hyperlink>/g)?.join('') ?? '').not.toContain(
    '<w:b/>'
  );
});

test('the read rule is the write rule: each span with text is held where its run write is dropped', () => {
  const shapes = [
    BODY,
    INLINE,
    `<w:p>${run('Before')}</w:p>${tocWithRows([ptab, tab, ptab])}<w:p>${run('After')}</w:p>`,
    `<w:p>${run('Before')}${ptab}${begin}${tocRow('Entry 0', 0, ptab)}</w:p><w:p>${tocRow('Entry 1', 1, ptab)}${end}${ptab}${run('Heading')}</w:p>`,
    `<w:p>${run('Before')}</w:p><w:p><w:fldSimple w:instr=" TOC \\o &quot;1-1&quot; ">${run('Entry')}</w:fldSimple></w:p><w:p>${run('After')}</w:p>`,
  ];
  for (const body of shapes) {
    const { surface } = mount(body);
    const part = surface.session.part();
    surface.selectAll();
    const layout = surface.layout();
    let checked = 0;
    for (const span of spansInSelection(
      layout,
      surface.state().selection,
      everyStoryOrder(layout)
    )) {
      const { paragraphId, start, end } = span.range;
      if (end <= start) continue;
      const dropped = runPropertyEdits(part, paragraphId, start, end, {
        localName: 'b',
      }).some((edit) =>
        opTouchesTocRange(part, {
          op: 'setRunProperties',
          paragraphId,
          start: edit.start,
          end: edit.end,
          properties: edit.properties,
        })
      );
      expect(tocHoldsSpan(part, span.range)).toBe(dropped);
      checked += 1;
    }
    expect(checked).toBeGreaterThan(2);
  }
});
