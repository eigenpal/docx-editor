// The "Repeat as header row" command (issue #2626). `w:tblHeader` (CT_OnOff in CT_TrPr,
// ECMA-376 Part 1, 17.4.49) repeats a row at the top of each page the table continues onto. Only
// rows in a run that starts at the first row count, so the command keeps that run contiguous.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { paragraphTextFromLayout } from '../../layout/semantic-interaction.ts';
import { SUGGESTING_HEADER_ROW_REFUSAL } from '../surface-suggesting-structure.ts';
import { HEADER_ROW_MERGED_REASON, HEADER_ROW_START_REASON } from '../table-header-rows.ts';
import { validateTableProperties } from '../../store/store/tree-op-table-authoring.ts';
import { chromeSlotIsToggle, toolbarCommandState } from '../toolbar-commands.ts';
import { docx, selectCellRectangle } from './paginated-surface-fixtures.ts';

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const HEADER = '<w:trPr><w:tblHeader/></w:trPr>';
const row = (text: string, header = false) =>
  `<w:tr>${header ? HEADER : ''}<w:tc>${p(text)}</w:tc></w:tr>`;
const table = (headers = 0) =>
  '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>' +
  ['r0', 'r1', 'r2'].map((text, index) => row(text, index < headers)).join('') +
  `</w:tbl>${p('after')}`;
const TOGGLE = { type: 'toggleHeaderRow' } as const;

const editors: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

function mount(body: string): DocxEditorInstance {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: docx(body), author: 'Writer' });
  if (!editor.surface) throw new Error('surface failed to mount');
  editors.push(editor);
  return editor;
}

function caretIn(editor: DocxEditorInstance, text: string): void {
  const surface = editor.surface!;
  const id = surface.session
    .paragraphIds()
    .find((candidate) => paragraphTextFromLayout(surface.layout(), candidate) === text);
  if (!id) throw new Error(`no paragraph ${text}`);
  surface.setSelection({
    anchor: { paragraphId: id, offset: 0 },
    head: { paragraphId: id, offset: 0 },
  });
}

/** The saved `w:tr` elements. */
async function savedRows(editor: DocxEditorInstance): Promise<string[]> {
  const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
  return xml.match(/<w:tr\b[\s\S]*?<\/w:tr>/g) ?? [];
}

/** Which rows state their own `w:tblHeader` on, in the saved document. */
async function headerFlags(editor: DocxEditorInstance): Promise<boolean[]> {
  return (await savedRows(editor)).map(
    (tr) => tr.includes('w:tblHeader') && !tr.includes('w:tblHeader w:val="0"')
  );
}

/** Which rows layout places in the header group. */
function layoutHeaders(editor: DocxEditorInstance): boolean[] {
  const table = editor
    .surface!.layout()
    .pages[0]!.fragments.find((fragment) => fragment.kind === 'table');
  if (table?.kind !== 'table') throw new Error('no table');
  return table.rows.filter((row) => !row.isHeaderRepeat).map((row) => row.isHeaderRow);
}

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** A table whose style makes its first row a header row (`w:tblStylePr` `firstRow`). */
function styledHeaderDocx(): Uint8Array {
  const body =
    '<w:tbl><w:tblPr><w:tblStyle w:val="Grid"/><w:tblLook w:firstRow="1"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>' +
    row('r0') +
    row('r1') +
    `</w:tbl>${p('after')}`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rIdStyles" Type="${R}/styles" Target="styles.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
    'word/styles.xml': strToU8(
      `<w:styles xmlns:w="${W}"><w:style w:type="table" w:styleId="Grid"><w:name w:val="Grid"/>` +
        '<w:tblStylePr w:type="firstRow"><w:trPr><w:tblHeader/></w:trPr></w:tblStylePr>' +
        '</w:style></w:styles>'
    ),
  });
}

describe('toggleHeaderRow', () => {
  test('marks the first row, shows the checked state, and undoes in one step', async () => {
    const editor = mount(table());
    caretIn(editor, 'r0');
    expect(editor.isActive(TOGGLE)).toBe(false);
    expect(editor.can(TOGGLE)).toEqual({ ok: true });
    expect(editor.exec(TOGGLE).ok).toBe(true);
    expect(await headerFlags(editor)).toEqual([true, false, false]);
    expect(editor.isActive(TOGGLE)).toBe(true);
    expect(toolbarCommandState(editor, 'table.headerRow')).toMatchObject({
      enabled: true,
      active: true,
    });

    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(await headerFlags(editor)).toEqual([false, false, false]);
    expect(editor.isActive(TOGGLE)).toBe(false);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(await headerFlags(editor)).toEqual([true, false, false]);
  });

  test('extends the header run with the row directly below it', async () => {
    const editor = mount(table(1));
    caretIn(editor, 'r1');
    expect(editor.isActive(TOGGLE)).toBe(false);
    expect(editor.exec(TOGGLE).ok).toBe(true);
    expect(await headerFlags(editor)).toEqual([true, true, false]);
  });

  test('marks every selected row from the first row', async () => {
    const editor = mount(table());
    selectCellRectangle(editor.surface!, { row: 0, column: 0 }, { row: 1, column: 0 });
    expect(editor.exec(TOGGLE).ok).toBe(true);
    expect(await headerFlags(editor)).toEqual([true, true, false]);
    expect(editor.isActive(TOGGLE)).toBe(true);
  });

  test('turns off the selected header row and the header rows below it', async () => {
    const editor = mount(table(3));
    caretIn(editor, 'r1');
    expect(editor.isActive(TOGGLE)).toBe(true);
    expect(editor.exec(TOGGLE).ok).toBe(true);
    // A header row after a body row would not repeat, so r2 turns off with r1.
    expect(await headerFlags(editor)).toEqual([true, false, false]);
  });

  test('refuses a row that does not join the header run, and changes nothing', async () => {
    const editor = mount(table());
    caretIn(editor, 'r2');
    expect(editor.can(TOGGLE)).toMatchObject({ ok: false, reason: HEADER_ROW_START_REASON });
    expect(editor.exec(TOGGLE).ok).toBe(false);
    expect(toolbarCommandState(editor, 'table.headerRow')).toMatchObject({
      enabled: false,
      disabledReason: HEADER_ROW_START_REASON,
    });
    expect(await headerFlags(editor)).toEqual([false, false, false]);
  });

  test('is disabled outside a table', () => {
    const editor = mount(table());
    caretIn(editor, 'after');
    expect(editor.can(TOGGLE).ok).toBe(false);
    expect(editor.isActive(TOGGLE)).toBe(false);
  });

  test('refuses while suggesting instead of writing an untracked change', async () => {
    const editor = mount(table());
    editor.surface!.setEditingMode('suggest');
    caretIn(editor, 'r0');
    expect(editor.can(TOGGLE)).toMatchObject({
      ok: false,
      reason: SUGGESTING_HEADER_ROW_REFUSAL,
    });
    expect(editor.exec(TOGGLE).ok).toBe(false);
    expect(await headerFlags(editor)).toEqual([false, false, false]);
  });

  test('turns off a header row that the table style sets, and turns it on again', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({ container, document: styledHeaderDocx(), author: 'Writer' });
    editors.push(editor);
    caretIn(editor, 'r0');
    expect(layoutHeaders(editor)).toEqual([true, false]);
    expect(editor.isActive(TOGGLE)).toBe(true);
    expect(editor.exec(TOGGLE).ok).toBe(true);
    expect(layoutHeaders(editor)).toEqual([false, false]);
    expect((await savedRows(editor))[0]).toContain('<w:tblHeader w:val="0"/>');
    expect(editor.isActive(TOGGLE)).toBe(false);
    expect(editor.exec(TOGGLE).ok).toBe(true);
    expect(layoutHeaders(editor)).toEqual([true, false]);
    expect(editor.isActive(TOGGLE)).toBe(true);
  });

  test('leaves the rows outside the change as they are', async () => {
    const editor = mount(
      '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>' +
        row('r0') +
        `<w:tr><w:trPr><w:cantSplit/><w:tblHeader w:val="0"/></w:trPr><w:tc>${p('r1')}</w:tc></w:tr>` +
        row('r2', true) +
        `</w:tbl>${p('after')}`
    );
    const before = await savedRows(editor);
    caretIn(editor, 'r0');
    expect(editor.exec(TOGGLE).ok).toBe(true);
    const after = await savedRows(editor);
    expect(after[0]).toContain('w:tblHeader');
    expect(after.slice(1)).toEqual(before.slice(1));
    // Turning the row off again removes its own toggle and the `w:trPr` left empty.
    expect(editor.exec(TOGGLE).ok).toBe(true);
    expect((await savedRows(editor))[0]).not.toContain('w:trPr');
  });

  test('marks a row that only a merge keeps in the header rows, so the run stays whole', async () => {
    const merged = (text: string, merge: string, header: boolean) =>
      `<w:tr>${header ? HEADER : ''}<w:tc><w:tcPr><w:vMerge${merge}/></w:tcPr>${p(text)}</w:tc>` +
      `<w:tc>${p(`${text}b`)}</w:tc></w:tr>`;
    const editor = mount(
      '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
        merged('r0', ' w:val="restart"', true) +
        merged('r1', '', false) +
        `<w:tr><w:tc>${p('r2')}</w:tc><w:tc>${p('r2b')}</w:tc></w:tr>` +
        `</w:tbl>${p('after')}`
    );
    caretIn(editor, 'r2');
    expect(editor.exec(TOGGLE).ok).toBe(true);
    expect(await headerFlags(editor)).toEqual([true, true, true]);
  });

  test('refuses to turn off a row that only a merge keeps in the header rows', async () => {
    const merged = (text: string, merge: string, header: boolean) =>
      `<w:tr>${header ? HEADER : ''}<w:tc><w:tcPr><w:vMerge${merge}/></w:tcPr>${p(text)}</w:tc>` +
      `<w:tc>${p(`${text}b`)}</w:tc></w:tr>`;
    const editor = mount(
      '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
        merged('r0', ' w:val="restart"', true) +
        merged('r1', '', false) +
        `</w:tbl>${p('after')}`
    );
    const before = await savedRows(editor);
    caretIn(editor, 'r1b');
    expect(editor.isActive(TOGGLE)).toBe(true);
    expect(editor.can(TOGGLE)).toMatchObject({ ok: false, reason: HEADER_ROW_MERGED_REASON });
    expect(editor.exec(TOGGLE).ok).toBe(false);
    expect(await savedRows(editor)).toEqual(before);
  });

  test('the store refuses malformed per-row header edits', () => {
    const editor = mount(table());
    const part = editor.surface!.session.part();
    const tableId = editor.surface!.layout().pages[0]!.fragments.find((f) => f.kind === 'table')!;
    if (tableId.kind !== 'table') throw new Error('no table');
    const rowId = tableId.rows[0]!.id;
    const check = (headerRowFlags: unknown, extra: Record<string, unknown> = {}) =>
      validateTableProperties(part, {
        op: 'setTableProperties',
        tableId: tableId.tableId,
        headerRowFlags,
        ...extra,
      } as never);
    expect(check([{ rowId, flag: 'on' }])).toBeNull();
    expect(check([])).toBe('invalidArgs');
    expect(check([{ rowId, flag: 'maybe' }])).toBe('invalidArgs');
    expect(check([{ rowId: 'missing', flag: 'on' }])).toBe('invalidArgs');
    expect(
      check([
        { rowId, flag: 'on' },
        { rowId, flag: 'off' },
      ])
    ).toBe('invalidArgs');
    expect(check([{ rowId, flag: 'on', extra: 1 }])).toBe('invalidArgs');
    expect(check([{ rowId, flag: 'on' }], { headerRowCount: 1 })).toBe('invalidArgs');
  });

  test('the chrome slot is a toggle', () => {
    expect(chromeSlotIsToggle('table.headerRow')).toBe(true);
  });
});
