// Paragraph values over a selection that reaches a generated table of contents.
//
// The TOC field result (§17.16.5.68) is read-only, so a paragraph format such as alignment
// (`w:jc`, §17.3.1.13) skips the paragraphs that hold its generated text and writes the rest.
// The toolbar's paragraph values read the same paragraphs the write changes, so after Select
// All and Center the selection reads centered and Center shows pressed. A selection of nothing
// but generated paragraphs still reads them.

import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { zipSync, strToU8 } from 'fflate';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import type { EditorCommand } from '../../contracts/editor.ts';
import { toolbarCommandState } from '../toolbar-commands.ts';
import {
  TOC_READ_ONLY_REFUSAL,
  opTouchesTocRange,
  tocProtectsParagraph,
} from '../surface-toc-ranges.ts';

const run = (s: string) => `<w:r><w:t>${s}</w:t></w:r>`;
const begin =
  '<w:r><w:fldChar w:fldCharType="begin"/><w:instrText>TOC \\o "1-1" \\h</w:instrText><w:fldChar w:fldCharType="separate"/></w:r>';
const end = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
// Generated rows carry their own paragraph values, as a TOC result does.
const ROW_PPR =
  '<w:pPr><w:pStyle w:val="TOC1"/><w:bidi/><w:spacing w:before="240" w:after="120" w:line="360" w:lineRule="auto"/><w:ind w:left="720"/><w:jc w:val="both"/></w:pPr>';
const row = (s: string, lead = '') => `<w:p>${ROW_PPR}${lead}${run(s)}</w:p>`;
// 0 Before, 1-2 rows, 3 closing line, 4 After.
const BODY = `<w:p>${run('Before')}</w:p>${row('Entry 1', begin)}${row('Entry 2')}<w:p>${end}</w:p><w:p>${run('After')}</w:p>`;
// 0 "Before" + begin + row, 1 "Pg" + end mark + "Heading", 2 After.
const INLINE = `<w:p>${run('Before')}${begin}${run('Entry 1')}</w:p><w:p>${run('Pg')}${end}${run('Heading')}</w:p><w:p>${run('After')}</w:p>`;

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const PKG = 'http://schemas.openxmlformats.org/package/2006';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const style = (id: string) =>
  `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${id}"/></w:style>`;
// Outline level 0 (§17.3.1.20), so a TOC refresh writes a row for each heading.
const HEADING1 =
  '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="Heading1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>';
/** A package with Normal, Heading1, and TOC1 paragraph styles. */
function docx(body: string): Uint8Array {
  const xml = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${xml}.document.main+xml"/>` +
        `<Override PartName="/word/styles.xml" ContentType="${xml}.styles+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${OFFICE}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${OFFICE}/styles" Target="styles.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
    'word/styles.xml': strToU8(
      `<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${HEADING1}${style('TOC1')}</w:styles>`
    ),
  });
}

const editors: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

function mount(body: string) {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: docx(body),
  });
  editors.push(editor);
  return { editor, surface: editor.surface! };
}
const formatting = (editor: DocxEditorInstance) => editor.snapshot().formatting!;
const rowXml = (editor: DocxEditorInstance) =>
  (serializeOoxmlPart(editor.surface!.session.part()).match(/<w:p\b[\s\S]*?<\/w:p>/g) ?? []).filter(
    (p) => p.includes('>Entry ')
  );

test('Select All and Center: the selection reads centered and Center shows pressed', () => {
  const { editor, surface } = mount(BODY);
  const rowsBefore = rowXml(editor);
  surface.selectAll();
  expect(editor.exec({ type: 'setAlignment', align: 'center' })).toMatchObject({ ok: true });
  expect(formatting(editor).alignment).toBe('center');
  expect(formatting(editor).disagrees.alignment).toBe(false);
  expect(toolbarCommandState(editor, 'alignment.center').active).toBe(true);
  expect(editor.isActive({ type: 'setAlignment', align: 'center' })).toBe(true);
  // The generated rows are untouched.
  expect(rowXml(editor)).toEqual(rowsBefore);
});

const COMMANDS: readonly {
  readonly name: string;
  readonly command: EditorCommand;
  readonly read: (f: ReturnType<typeof formatting>) => unknown;
  readonly expected: unknown;
  readonly disagrees?: keyof ReturnType<typeof formatting>['disagrees'];
}[] = [
  {
    name: 'style',
    command: { type: 'setParagraphStyle', styleId: 'Heading1' },
    read: (f) => f.styleId,
    expected: 'Heading1',
  },
  {
    name: 'space before and after',
    command: { type: 'setParagraphSpacing', beforePt: 6, afterPt: 18 },
    read: (f) => [f.spaceBeforePt, f.spaceAfterPt],
    expected: [6, 18],
    disagrees: 'spaceBeforePt',
  },
  {
    name: 'line spacing',
    command: { type: 'setLineSpacing', rule: 'multiple', value: 2 },
    read: (f) => f.lineSpacing,
    expected: { rule: 'multiple', value: 2 },
    disagrees: 'lineSpacing',
  },
  {
    name: 'direction',
    command: { type: 'setParagraphDirection', direction: 'ltr' },
    read: (f) => f.direction,
    expected: 'ltr',
    disagrees: 'direction',
  },
];

for (const { name, command, read, expected, disagrees } of COMMANDS) {
  test(`Select All and a ${name} change: the selection reads the new value`, () => {
    const { editor, surface } = mount(BODY);
    const rowsBefore = rowXml(editor);
    surface.selectAll();
    expect(editor.exec(command)).toMatchObject({ ok: true });
    expect(read(formatting(editor))).toEqual(expected);
    if (disagrees) expect(formatting(editor).disagrees[disagrees]).toBe(false);
    expect(rowXml(editor)).toEqual(rowsBefore);
  });
}

test('indent over Select All reads the paragraphs outside the TOC', () => {
  const { editor, surface } = mount(BODY);
  surface.selectAll();
  expect(formatting(editor).indent).toMatchObject({
    left: 0,
    mixed: { left: false, right: false, firstLine: false },
  });
});

test('a caret or a selection only inside the TOC still reads its paragraphs', () => {
  const { editor, surface } = mount(BODY);
  const ids = surface.session.paragraphIds();
  surface.setSelection({
    anchor: { paragraphId: ids[1]!, offset: 2 },
    head: { paragraphId: ids[1]!, offset: 2 },
  });
  expect(formatting(editor).alignment).toBe('both');
  expect(formatting(editor).styleId).toBe('TOC1');
  surface.setSelection({
    anchor: { paragraphId: ids[1]!, offset: 1 },
    head: { paragraphId: ids[2]!, offset: 3 },
  });
  expect(formatting(editor).alignment).toBe('both');
  expect(formatting(editor).disagrees.alignment).toBe(false);
  expect(formatting(editor).indent?.left).toBe(720);
  // The press is refused, so the value stays the rows' own.
  expect(toolbarCommandState(editor, 'alignment.center').enabled).toBe(false);
});

test('a selection from the TOC into the body reads the body paragraphs', () => {
  const { editor, surface } = mount(BODY);
  const ids = surface.session.paragraphIds();
  surface.setSelection({
    anchor: { paragraphId: ids[2]!, offset: 2 },
    head: { paragraphId: ids[4]!, offset: 3 },
  });
  expect(formatting(editor).alignment).toBe('left');
  expect(editor.exec({ type: 'setAlignment', align: 'center' })).toMatchObject({ ok: true });
  expect(toolbarCommandState(editor, 'alignment.center').active).toBe(true);
});

test('a field that starts and ends mid-paragraph: its edge paragraphs follow the write', () => {
  const { editor, surface } = mount(INLINE);
  const paragraphs = () =>
    serializeOoxmlPart(surface.session.part()).match(/<w:p\b[\s\S]*?<\/w:p>/g) ?? [];
  const edgesBefore = paragraphs().slice(0, 2);
  surface.selectAll();
  expect(editor.exec({ type: 'setAlignment', align: 'center' })).toMatchObject({ ok: true });
  expect(formatting(editor).alignment).toBe('center');
  expect(toolbarCommandState(editor, 'alignment.center').active).toBe(true);
  // Both edge paragraphs hold generated text, so neither changed.
  expect(paragraphs().slice(0, 2)).toEqual(edgesBefore);
});

test('tab stops read the paragraphs outside the TOC; removing one is refused as a whole', () => {
  const tabbed = (s: string) =>
    `<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="1440"/></w:tabs></w:pPr>${run(s)}</w:p>`;
  const body = `${tabbed('Before')}${row('Entry 1', begin)}<w:p>${end}</w:p>${tabbed('After')}`;
  const { editor, surface } = mount(body);
  surface.selectAll();
  expect(formatting(editor).tabStops).toEqual([{ positionTwips: 1440, alignment: 'left' }]);
  expect(formatting(editor).disagrees.tabStops).toBe(false);
  // The command writes the selection as one unit, so it refuses before the write, not after.
  const remove = { type: 'removeTabMark', positionTwips: 1440 } as const;
  const refusal = { ok: false, reason: TOC_READ_ONLY_REFUSAL };
  expect(editor.can(remove)).toMatchObject(refusal);
  expect(editor.exec(remove)).toMatchObject(refusal);
});

test('undo restores the read', () => {
  const { editor, surface } = mount(BODY);
  surface.selectAll();
  expect(editor.exec({ type: 'setAlignment', align: 'center' })).toMatchObject({ ok: true });
  expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true });
  surface.selectAll();
  expect(formatting(editor).alignment).toBe('left');
  expect(toolbarCommandState(editor, 'alignment.center').active).toBe(false);
});

test('without a TOC, a mixed selection still disagrees', () => {
  const body = `<w:p>${run('One')}</w:p><w:p><w:pPr><w:jc w:val="right"/></w:pPr>${run('Two')}</w:p>`;
  const { editor, surface } = mount(body);
  surface.selectAll();
  expect(formatting(editor).alignment).toBeUndefined();
  expect(formatting(editor).disagrees.alignment).toBe(true);
});

test('the read rule is the write rule: one predicate for every TOC paragraph', () => {
  const simple = `<w:p>${run('Before')}</w:p><w:p><w:fldSimple w:instr=" TOC \\o &quot;1-1&quot; ">${run('Entry')}</w:fldSimple></w:p><w:p>${run('After')}</w:p>`;
  // A closing line whose end mark comes first, before a heading, takes paragraph formats.
  const closing = `<w:p>${begin}${run('Entry')}</w:p><w:p>${end}${run('Heading')}</w:p>`;
  const control = `<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent><w:p>${begin}${run('Entry')}</w:p><w:p>${end}</w:p></w:sdtContent></w:sdt><w:p>${run('After')}</w:p>`;
  const two = `${BODY}<w:p>${begin}${run('Second')}</w:p><w:p>${end}</w:p>`;
  for (const body of [BODY, INLINE, simple, closing, control, two]) {
    const { surface } = mount(body);
    const part = surface.session.part();
    for (const paragraphId of surface.session.paragraphIds()) {
      const write = opTouchesTocRange(part, {
        op: 'setParagraphProperties',
        paragraphId,
        properties: [{ localName: 'jc', attributes: { val: 'center' } }],
      });
      expect(tocProtectsParagraph(part, paragraphId)).toBe(write);
    }
  }
});

// A row the editor's own refresh writes holds an absolute position tab (`w:ptab`, §17.3.3.23)
// before a PAGEREF field (§17.16.5.45). The tab takes no model offset.
const ptab = '<w:r><w:ptab w:relativeTo="margin" w:alignment="right" w:leader="dot"/></w:r>';
const pageRef = (anchor: string, page: string) =>
  `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGEREF ${anchor} \\h </w:instrText></w:r>` +
  `<w:r><w:fldChar w:fldCharType="separate"/></w:r>${run(page)}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;
const ptabRow = (text: string, k: number, lead = '', trail = '') =>
  `<w:p>${ROW_PPR}${lead}<w:hyperlink w:anchor="_Toc${k}">${run(text)}${ptab}${pageRef(`_Toc${k}`, String(k + 1))}</w:hyperlink>${trail}</w:p>`;
const PTAB_ROWS = `<w:p>${run('Before')}</w:p>${ptabRow('Entry 1', 1, begin)}${ptabRow('Entry 2', 2, '', end)}<w:p>${run('After')}</w:p>`;
const heading = (text: string) =>
  `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${run(text)}</w:p>`;
const STALE = `<w:p>${run('Before')}</w:p><w:p>${begin}</w:p><w:p>${run('Old cached entry')}</w:p><w:p>${end}</w:p>${heading('Introduction')}${heading('Details')}<w:p>${run('After')}</w:p>`;

test('after the editor refreshes the TOC, Select All and Center reads centered', () => {
  const { editor, surface } = mount(STALE);
  expect(editor.exec({ type: 'refreshToc', mode: 'entire' })).toEqual({ ok: true, changed: true });
  const paragraphs = () =>
    serializeOoxmlPart(surface.session.part()).match(/<w:p\b[\s\S]*?<\/w:p>/g) ?? [];
  const rows = () => paragraphs().filter((p) => p.includes('<w:ptab '));
  const rowsBefore = rows();
  expect(rowsBefore.length).toBe(2);
  surface.selectAll();
  expect(editor.exec({ type: 'setAlignment', align: 'center' })).toMatchObject({ ok: true });
  expect(formatting(editor).alignment).toBe('center');
  expect(formatting(editor).disagrees.alignment).toBe(false);
  expect(toolbarCommandState(editor, 'alignment.center').active).toBe(true);
  expect(rows()).toEqual(rowsBefore);
  const after = paragraphs().find((p) => p.includes('>After<'))!;
  expect(after).toContain('<w:jc w:val="center"/>');
});

test('rows with an absolute position tab: Select All and Center reads centered', () => {
  const { editor, surface } = mount(PTAB_ROWS);
  const rowsBefore = rowXml(editor);
  surface.selectAll();
  expect(editor.exec({ type: 'setAlignment', align: 'center' })).toMatchObject({ ok: true });
  expect(formatting(editor).alignment).toBe('center');
  expect(toolbarCommandState(editor, 'alignment.center').active).toBe(true);
  expect(rowXml(editor)).toEqual(rowsBefore);
});

test('the read rule is the write rule for refreshed and absolute-position-tab rows', () => {
  const refreshed = mount(STALE);
  expect(refreshed.editor.exec({ type: 'refreshToc', mode: 'entire' }).ok).toBe(true);
  for (const surface of [refreshed.surface, mount(PTAB_ROWS).surface]) {
    const part = surface.session.part();
    const protectedIds = surface.session
      .paragraphIds()
      .filter((paragraphId) => tocProtectsParagraph(part, paragraphId));
    expect(protectedIds.length).toBeGreaterThan(0);
    for (const paragraphId of surface.session.paragraphIds()) {
      const write = opTouchesTocRange(part, {
        op: 'setParagraphProperties',
        paragraphId,
        properties: [{ localName: 'jc', attributes: { val: 'center' } }],
      });
      expect(tocProtectsParagraph(part, paragraphId)).toBe(write);
    }
  }
});
