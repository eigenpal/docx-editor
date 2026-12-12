// A table that holds a locked content control still takes row and column inserts and deletes
// away from that control (issue #2413). Only the rows and cells an operation changes answer it.
//
// `lock` (Locking Setting), ECMA-376 Part 1 §17.5.2.23, `CT_Lock`; `ST_Lock`, §17.18.49;
// `tr` (Table Row), §17.4.78; `tc` (Table Cell), §17.4.65.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import {
  tableColumnOccurrenceTargetFrom,
  tableRowOccurrenceTargetFrom,
  visitTableOccurrences,
} from '../../layout/table-interaction-targets.ts';
import { TABLE_LOCKED_REASON } from '../table-command-plan.ts';
import { stubReviewModule } from './review-test-module.ts';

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
const sdt = (lock: string, content: string) =>
  `<w:sdt><w:sdtPr><w:lock w:val="${lock}"/></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const grid =
  '<w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>';
/** B1 holds the control, so a delete of another row never lands the caret in it. */
const table = (b1: string) =>
  p('Before') +
  `<w:tbl>${grid}<w:tr>${tc(p('A1'))}${tc(b1)}</w:tr>` +
  `<w:tr>${tc(p('A2'))}${tc(p('B2'))}</w:tr><w:tr>${tc(p('A3'))}${tc(p('B3'))}</w:tr></w:tbl>` +
  p('After');
const block = (lock: string) => table(sdt(lock, p('Locked')));
const inline = (lock: string) =>
  table(
    `<w:p><w:r><w:t xml:space="preserve">x </w:t></w:r>${sdt(lock, '<w:r><w:t>Locked</w:t></w:r>')}</w:p>`
  );

const editors: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
});

function mount(body: string, cell: string, suggesting = false): DocxEditorInstance {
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
  const session = editor.surface!.session;
  const lines = session.bodyText().split('\n');
  const id = session.paragraphIds()[lines.findIndex((line) => line.startsWith(cell))]!;
  editor.surface!.setSelection({
    anchor: { paragraphId: id, offset: 1 },
    head: { paragraphId: id, offset: 1 },
  });
  return editor;
}

async function documentXml(editor: DocxEditorInstance): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
}

async function cells(editor: DocxEditorInstance): Promise<string> {
  const xml = await documentXml(editor);
  const table = xml.slice(xml.indexOf('<w:tbl>'), xml.indexOf('</w:tbl>'));
  return [...table.matchAll(/<w:tr[ >].*?<\/w:tr>/g)]
    .map((row) =>
      [...row[0]!.matchAll(/<w:tc>.*?<\/w:tc>/g)]
        .map((cell) =>
          [...cell[0]!.matchAll(/<w:t(?: [^>]*)?>([^<]*)</g)].map((m) => m[1]).join('')
        )
        .join('|')
    )
    .join(' / ');
}

function firstTableOccurrence(editor: DocxEditorInstance, rowIndex: number) {
  let found: Parameters<Parameters<typeof visitTableOccurrences>[1]>[0] | null = null;
  visitTableOccurrences(editor.surface!.layout(), (occurrence) => {
    if (occurrence.rowIndex === rowIndex && !found) found = occurrence;
  });
  return found!;
}

const OK = { ok: true, changed: true };
const REFUSED = { ok: false, code: 'locked', reason: TABLE_LOCKED_REASON };
const LOCKS = ['contentLocked', 'sdtLocked', 'sdtContentLocked'] as const;

describe('rows beside or holding a locked control', () => {
  for (const lock of LOCKS) {
    for (const [name, body] of [
      ['block', block(lock)],
      ['inline', inline(lock)],
    ] as const) {
      test(`${lock} ${name}: rows insert and delete in another row`, async () => {
        const below = mount(body, 'A2');
        expect(below.can({ type: 'insertRow', where: 'below' })).toEqual({ ok: true });
        expect(below.exec({ type: 'insertRow', where: 'below' })).toEqual(OK);
        expect(await cells(below)).toMatch(/ \/ A2\|B2 \/ \| \/ A3\|B3$/);
        expect(below.exec({ type: 'insertRow', where: 'above' })).toEqual(OK);

        const removed = mount(body, 'A3');
        expect(removed.exec({ type: 'deleteRow' })).toEqual(OK);
        expect(await cells(removed)).toMatch(/ \/ A2\|B2$/);
        expect(removed.exec({ type: 'undo' }).ok).toBe(true);
        expect(await cells(removed)).toMatch(/ \/ A3\|B3$/);
      });

      test(`${lock} ${name}: inserting beside the control's row succeeds and keeps the control intact`, async () => {
        const editor = mount(body, 'A1');
        expect(editor.can({ type: 'insertRow', where: 'below' })).toEqual({ ok: true });
        expect(editor.exec({ type: 'insertRow', where: 'below' })).toEqual(OK);
        const expectedB1 = name === 'inline' ? 'x Locked' : 'Locked';
        expect(await cells(editor)).toBe(`A1|${expectedB1} / | / A2|B2 / A3|B3`);

        const above = mount(body, 'A1');
        expect(above.can({ type: 'insertRow', where: 'above' })).toEqual({ ok: true });
        expect(above.exec({ type: 'insertRow', where: 'above' })).toEqual(OK);
        expect(await cells(above)).toBe(`| / A1|${expectedB1} / A2|B2 / A3|B3`);
        const xml = await documentXml(above);
        expect(xml).toContain(`w:val="${lock}"`);
        expect(xml).toContain('<w:t>Locked</w:t>');
      });

      test(`${lock} ${name}: deleting the control's row refuses with a lock reason`, async () => {
        const editor = mount(body, 'A1');
        const before = await cells(editor);
        expect(editor.can({ type: 'deleteRow' })).toEqual(REFUSED);
        expect(editor.exec({ type: 'deleteRow' })).toEqual(REFUSED);
        expect(await cells(editor)).toBe(before);
      });
    }
  }

  test('explicit hover insert targets succeed on a row holding an inline contentLocked control', async () => {
    const editor = mount(inline('contentLocked'), 'A2');
    const revision = editor.surface!.session.packageRevision();
    const row0 = firstTableOccurrence(editor, 0);
    const rowTarget = tableRowOccurrenceTargetFrom(revision, row0);
    expect(editor.can({ type: 'insertRow', where: 'below', target: rowTarget })).toEqual({
      ok: true,
    });
    expect(editor.exec({ type: 'insertRow', where: 'below', target: rowTarget })).toEqual(OK);
    expect(await cells(editor)).toBe('A1|x Locked / | / A2|B2 / A3|B3');

    const colRevision = editor.surface!.session.packageRevision();
    const updatedRow0 = firstTableOccurrence(editor, 0);
    const colTarget = tableColumnOccurrenceTargetFrom(
      colRevision,
      updatedRow0,
      updatedRow0.row.cells[1]!
    );
    expect(editor.can({ type: 'insertColumn', where: 'right', target: colTarget })).toEqual({
      ok: true,
    });
    expect(editor.exec({ type: 'insertColumn', where: 'right', target: colTarget })).toEqual(OK);
    expect(await cells(editor)).toBe('A1|x Locked| / || / A2|B2| / A3|B3|');
    const xml = await documentXml(editor);
    expect(xml).toContain('w:val="contentLocked"');
    expect(xml).toContain('<w:t>Locked</w:t>');
  });
});

describe('columns beside a locked control', () => {
  test('contentLocked: columns insert, and a deleted column takes the control', async () => {
    const inserted = mount(block('contentLocked'), 'A2');
    expect(inserted.exec({ type: 'insertColumn', where: 'right' })).toEqual(OK);
    expect(await cells(inserted)).toBe('A1||Locked / A2||B2 / A3||B3');

    const removed = mount(block('contentLocked'), 'B2');
    expect(removed.can({ type: 'deleteColumn' })).toEqual({ ok: true });
    expect(removed.exec({ type: 'deleteColumn' })).toEqual(OK);
    expect(await cells(removed)).toBe('A1 / A2 / A3');
  });

  for (const lock of ['sdtLocked', 'sdtContentLocked'] as const) {
    test(`${lock}: columns insert beside the control, while deleting its column refuses`, async () => {
      const inserted = mount(block(lock), 'B2');
      expect(inserted.can({ type: 'insertColumn', where: 'right' })).toEqual({ ok: true });
      expect(inserted.exec({ type: 'insertColumn', where: 'right' })).toEqual(OK);
      expect(await cells(inserted)).toBe('A1|Locked| / A2|B2| / A3|B3|');
      const xml = await documentXml(inserted);
      expect(xml).toContain(`w:val="${lock}"`);
      expect(xml).toContain('<w:t>Locked</w:t>');

      const insertedLeft = mount(block(lock), 'B2');
      expect(insertedLeft.can({ type: 'insertColumn', where: 'left' })).toEqual({ ok: true });
      expect(insertedLeft.exec({ type: 'insertColumn', where: 'left' })).toEqual(OK);
      expect(await cells(insertedLeft)).toBe('A1||Locked / A2||B2 / A3||B3');

      const editor = mount(block(lock), 'B2');
      const before = await cells(editor);
      expect(editor.can({ type: 'deleteColumn' })).toEqual(REFUSED);
      expect(editor.exec({ type: 'deleteColumn' })).toEqual(REFUSED);
      expect(await cells(editor)).toBe(before);
    });

    test(`${lock}: a column without the control deletes`, async () => {
      // The control is in B2 here, so the caret lands in B1, a plain paragraph.
      const body =
        `<w:tbl>${grid}<w:tr>${tc(p('A1'))}${tc(p('B1'))}</w:tr>` +
        `<w:tr>${tc(p('A2'))}${tc(sdt(lock, p('Locked')))}</w:tr></w:tbl>${p('After')}`;
      const editor = mount(body, 'A2');
      expect(editor.exec({ type: 'deleteColumn' })).toEqual(OK);
      expect(await cells(editor)).toBe('B1 / Locked');
    });
  }
});

describe('a table inside a locked control', () => {
  const wrapped = (lock: string) =>
    p('Before') +
    sdt(
      lock,
      `<w:tbl>${grid}<w:tr>${tc(p('A1'))}${tc(p('B1'))}</w:tr><w:tr>${tc(p('A2'))}${tc(p('B2'))}</w:tr></w:tbl>${p('In')}`
    ) +
    p('After');

  test('a content lock around the table refuses every row and column change', () => {
    for (const lock of ['contentLocked', 'sdtContentLocked']) {
      const editor = mount(wrapped(lock), 'A2');
      for (const command of [
        { type: 'insertRow', where: 'below' },
        { type: 'deleteRow' },
        { type: 'insertColumn', where: 'right' },
        { type: 'deleteColumn' },
      ] as const) {
        expect(editor.can(command)).toEqual(REFUSED);
        expect(editor.exec(command)).toEqual(REFUSED);
      }
    }
  });

  test('sdtLocked around the table lets its rows and columns change', () => {
    const editor = mount(wrapped('sdtLocked'), 'A2');
    expect(editor.exec({ type: 'insertRow', where: 'below' })).toEqual(OK);
    expect(editor.exec({ type: 'insertColumn', where: 'right' })).toEqual(OK);
  });
});

test('a suggested row insert succeeds both away from and beside a locked control', async () => {
  const away = mount(block('contentLocked'), 'A2', true);
  expect(away.exec({ type: 'insertRow', where: 'below' })).toEqual(OK);
  const beside = mount(block('contentLocked'), 'A1', true);
  expect(beside.exec({ type: 'insertRow', where: 'below' })).toEqual(OK);
  const xml = await documentXml(beside);
  expect(xml).toContain('w:val="contentLocked"');
  expect(xml).toContain('<w:t>Locked</w:t>');
});
