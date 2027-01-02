// Deleting a row or a column moves the caret into a neighbouring cell. That cell can start with
// a block that is not a paragraph, so the caret goes to its first paragraph in document order
// (issue #2414).
//
// `tc` (Table Cell), ECMA-376 Part 1 §17.4.65, `CT_Tc`, holds block-level content: a
// block-level content control (`sdt`, §17.5.2.29, `CT_SdtBlock`) or a nested table (`tbl`,
// §17.4.37) can come first.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function docx(body: string): Uint8Array {
  const main = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        `<Override PartName="/word/document.xml" ContentType="${main}"/></Types>`
    ),
    '_rels/.rels': strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const tc = (blocks: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${blocks}</w:tc>`;
const control = (content: string) =>
  `<w:sdt><w:sdtPr/><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const nested = (text: string) =>
  `<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr>${tc(p(text))}</w:tr></w:tbl>${p('')}`;
const table = (a1: string) =>
  p('Before') +
  '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
  `<w:tr>${tc(a1)}${tc(p('B1'))}</w:tr><w:tr>${tc(p('A2'))}${tc(p('B2'))}</w:tr></w:tbl>` +
  p('After');

const editors: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
});

function mount(body: string, paragraph: string): DocxEditorInstance {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: docx(body) });
  editors.push(editor);
  const session = editor.surface!.session;
  const id = session
    .paragraphIds()
    .find((candidate) => editorText(editor, candidate) === paragraph)!;
  editor.surface!.setSelection({
    anchor: { paragraphId: id, offset: 1 },
    head: { paragraphId: id, offset: 1 },
  });
  return editor;
}

function editorText(editor: DocxEditorInstance, paragraphId: string): string {
  const ids = editor.surface!.session.paragraphIds();
  return editor.surface!.session.bodyText().split('\n')[ids.indexOf(paragraphId)] ?? '';
}

async function texts(editor: DocxEditorInstance): Promise<string> {
  const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
  return [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((match) => match[1]).join(',');
}

const OK = { ok: true, changed: true };

describe('a row or column delete beside a cell that starts with another block', () => {
  for (const [name, a1, first] of [
    ['a content control', control(p('Inside')), 'Inside'],
    ['a nested table', nested('Inner'), 'Inner'],
  ] as const) {
    test(`deleting the last row lands the caret in ${name}`, async () => {
      const editor = mount(table(a1), 'A2');
      expect(editor.can({ type: 'deleteRow' })).toEqual({ ok: true });
      expect(editor.exec({ type: 'deleteRow' })).toEqual(OK);
      expect(await texts(editor)).toBe(`Before,${first},B1,After`);
      const caret = editor.surface!.state().selection.head;
      expect(editorText(editor, caret.paragraphId)).toBe(first);
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(await texts(editor)).toBe(`Before,${first},B1,A2,B2,After`);
    });

    test(`deleting the last column lands the caret in ${name}`, async () => {
      const editor = mount(table(a1), 'B2');
      expect(editor.can({ type: 'deleteColumn' })).toEqual({ ok: true });
      expect(editor.exec({ type: 'deleteColumn' })).toEqual(OK);
      expect(await texts(editor)).toBe(`Before,${first},A2,After`);
      expect(editorText(editor, editor.surface!.state().selection.head.paragraphId)).toBe(first);
    });
  }

  test('a merged-column table deletes its last column beside a control', async () => {
    const body =
      '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
      `<w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/><w:gridSpan w:val="2"/></w:tcPr>${control(p('Wide'))}</w:tc>${tc(p('C1'))}</w:tr>` +
      `<w:tr>${tc(p('A2'))}${tc(p('B2'))}${tc(p('C2'))}</w:tr></w:tbl>` +
      p('After');
    const editor = mount(body, 'C2');
    expect(editor.exec({ type: 'deleteColumn' })).toEqual(OK);
    expect(await texts(editor)).toBe('Wide,A2,B2,After');
    expect(editorText(editor, editor.surface!.state().selection.head.paragraphId)).toBe('Wide');
  });

  test('splitting a cell that starts with a control keeps the caret in its first paragraph', async () => {
    const editor = mount(table(control(p('Inside'))), 'Inside');
    expect(editor.exec({ type: 'splitCell', rows: 1, cols: 2 })).toEqual(OK);
    expect(editorText(editor, editor.surface!.state().selection.head.paragraphId)).toBe('Inside');
  });
});

describe('deleting every declared column or row', () => {
  const grid = '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>';
  const span = (text: string, width: string) =>
    `<w:tc><w:tcPr><w:gridSpan w:val="${width}"/></w:tcPr>${p(text)}</w:tc>`;
  const row = (cells: string) => `<w:tr>${cells}</w:tr>`;
  const alternate = (value: string) =>
    '<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
    'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">' +
    `<mc:Choice Requires="w14">${value}</mc:Choice><mc:Fallback>${value}</mc:Fallback></mc:AlternateContent>`;
  const wide = '<w:gridSpan w:val="2"/>';
  const west = (properties: string) => `<w:tc>${properties}${p('West')}</w:tc>` + tc(p('Open'));
  const schedule = (second: string) =>
    `<w:tbl><w:tblPr/>${grid}${row(span('North', '2'))}${second}</w:tbl>${p('End')}`;

  for (const [label, second] of [
    ['one wide cell', row(span('West', '3'))],
    ['a signed count', row(span('West', ' +003 '))],
    ['an unsupported count', row(span('West', '00000003'))],
    ['another cell', row(span('West', '2') + tc(p('Open')))],
    ['a leading gap', row('<w:trPr><w:gridBefore w:val="1"/></w:trPr>' + span('West', '2'))],
    ['a span in both compatibility branches', row(west(`<w:tcPr>${alternate(wide)}</w:tcPr>`))],
    ['alternate cell properties', row(west(alternate(`<w:tcPr>${wide}</w:tcPr>`)))],
    [
      'alternate row properties',
      row(alternate('<w:trPr><w:gridBefore w:val="1"/></w:trPr>') + west('')),
    ],
    [
      'a repeated initial gap',
      row('<w:trPr><w:gridBefore w:val="0"/><w:gridBefore w:val="1"/></w:trPr>' + west('')),
    ],
    ['a wrapped cell', row(control(span('West', '3')))],
    ['a wrapped row', control(row(span('West', '3')))],
  ] as const) {
    test(`keeps the table when ${label} extends the grid`, async () => {
      const editor = mount(schedule(second), 'North');
      const original = editor.surface!.session.part();
      const before = await texts(editor);
      expect(before).toContain('West');
      const command = { type: 'deleteColumn' } as const;
      expect(editor.can(command)).toMatchObject({ ok: false, code: 'unsupported' });
      expect(editor.exec(command)).toMatchObject({ ok: false, code: 'unsupported' });
      expect(editor.surface!.session.part()).toBe(original);
      expect(await texts(editor)).toBe(before);
    });
  }
  test('a direct row is not the whole table when a control encloses another row', async () => {
    const editor = mount(schedule(control(row(span('West', '2')))), 'North');
    const remove = { type: 'deleteRow' } as const;
    expect(editor.can(remove).ok).toBe(true);
    expect(editor.exec(remove).ok).toBe(true);
    expect(await texts(editor)).toBe('West,End');
    const remaining = editor.surface!.session.part();
    expect(editor.can(remove).ok).toBe(false);
    expect(editor.exec(remove).ok).toBe(false);
    expect(editor.surface!.session.part()).toBe(remaining);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(await texts(editor)).toBe('North,West,End');
  });
  test('a single column deletion also needs the actual positions of the other cells', () => {
    const second = row(west(`<w:tcPr>${alternate(wide)}</w:tcPr>`));
    const editor = mount(
      `<w:tbl><w:tblPr/>${grid}${row(tc(p('North')) + tc(p('Noon')))}${second}</w:tbl>${p('End')}`,
      'North'
    );
    const before = editor.surface!.session.part();
    expect(editor.can({ type: 'deleteColumn' }).ok).toBe(false);
    expect(editor.exec({ type: 'deleteColumn' }).ok).toBe(false);
    expect(editor.surface!.session.part()).toBe(before);
  });

  test('a partial column deletion also checks the positions below a merged cell', () => {
    const three = grid.replace('</w:tblGrid>', '<w:gridCol w:w="3000"/></w:tblGrid>');
    const top = row(span('North', '2') + tc(p('Noon')));
    const second = row(west(`<w:tcPr>${alternate(wide)}</w:tcPr>`) + tc(p('Late')));
    const editor = mount(`<w:tbl><w:tblPr/>${three}${top}${second}</w:tbl>${p('End')}`, 'Noon');
    const before = editor.surface!.session.part();
    expect(editor.can({ type: 'deleteColumn' }).ok).toBe(false);
    expect(editor.exec({ type: 'deleteColumn' }).ok).toBe(false);
    expect(editor.surface!.session.part()).toBe(before);
  });

  test('alternate paragraph content does not affect the cell position', async () => {
    const editor = mount(schedule(row(tc(alternate(p('West'))) + tc(p('Open')))), 'North');
    expect(editor.exec({ type: 'deleteColumn' })).toEqual(OK);
    expect(await texts(editor)).toBe('End');
  });

  test('a cell spanning the full grid still allows deletion and undo', async () => {
    const editor = mount(schedule(row(tc(p('West')) + tc(p('Open')))), 'North');
    expect(editor.exec({ type: 'deleteColumn' })).toEqual(OK);
    expect(await texts(editor)).toBe('End');
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(await texts(editor)).toBe('North,West,Open,End');
  });
});
