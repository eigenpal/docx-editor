// Column commands while suggesting. An inserted column is one suggestion that marks each of its
// cells inserted (`cellIns`, ECMA-376 Part 1 §17.13.5.2), and a deleted one marks each cell
// deleted (`cellDel`, §17.13.5.1) and keeps its text. A column inside a horizontally merged cell
// (`gridSpan`, §17.4.17) has no tracked form, so it is refused with a reason.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import type { EditorCommand } from '../../contracts/editor.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import type { DeleteCellsSession } from '../popup-sessions.ts';
import { SUGGESTING_MERGED_COLUMN_REFUSAL } from '../table-cell-structure-plan.ts';
import { docx, selectCellRectangle } from './paginated-surface-fixtures.ts';
import { stubReviewModule } from './review-test-module.ts';

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const tc = (text: string, tcPr = '') =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${tcPr}</w:tcPr>${p(text)}</w:tc>`;
const tr = (...cells: string[]) => `<w:tr>${cells.join('')}</w:tr>`;
const table = (rows: string, tblPr = '') =>
  `<w:tbl><w:tblPr>${tblPr}</w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/>` +
  `<w:gridCol w:w="2000"/></w:tblGrid>${rows}</w:tbl>${p('after')}`;
const ROWS =
  tr(tc('a1'), tc('b1'), tc('c1')) +
  tr(tc('a2'), tc('b2'), tc('c2')) +
  tr(tc('a3'), tc('b3'), tc('c3'));
const PLAIN = table(ROWS);

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

function open(body: string, options: { mode?: 'suggest' | 'edit'; author?: string } = {}) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: docx(body),
    author: options.author ?? 'Writer',
    modules: [stubReviewModule()],
  });
  cleanups.push(() => {
    editor.destroy();
    container.remove();
  });
  if (!editor.surface) throw new Error('surface failed to mount');
  if (options.mode !== 'edit') editor.surface.setEditingMode('suggest');
  return { editor, container };
}

async function documentXml(editor: DocxEditorInstance): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
}

/** The text of each cell, with `+` before an inserted cell and `-` before a deleted one. */
async function cells(editor: DocxEditorInstance): Promise<string[][]> {
  const xml = await documentXml(editor);
  return [...xml.matchAll(/<w:tr\b[^>]*>(.*?)<\/w:tr>/gs)].map((row) =>
    [...row[1]!.matchAll(/<w:tc>(.*?)<\/w:tc>/gs)].map((cell) => {
      const mark = /<w:cell(Ins|Del) /.exec(cell[1]!)?.[1];
      const text = [...cell[1]!.matchAll(/<w:(?:t|delText)(?: [^>]*)?>([^<]*)</g)].map((t) => t[1]);
      return `${mark === 'Ins' ? '+' : mark === 'Del' ? '-' : ''}${text.join('')}`;
    })
  );
}

const at = (editor: DocxEditorInstance, row: number, column: number) =>
  selectCellRectangle(editor.surface!, { row, column }, { row, column });
const run = (editor: DocxEditorInstance, command: EditorCommand) => {
  expect(editor.can(command)).toEqual({ ok: true });
  const result = editor.exec(command);
  expect(result.ok).toBe(true);
  return result;
};
const revisionIds = (xml: string) =>
  new Set([...xml.matchAll(/<w:cell(?:Ins|Del) [^>]*w:id="(\d+)"/g)].map((match) => match[1]));

const ORIGINAL = [
  ['a1', 'b1', 'c1'],
  ['a2', 'b2', 'c2'],
  ['a3', 'b3', 'c3'],
];

describe('a column command while suggesting', () => {
  test('Delete column marks the column and keeps its text', async () => {
    const { editor } = open(PLAIN);
    at(editor, 0, 1);
    run(editor, { type: 'deleteColumn' });
    expect(await cells(editor)).toEqual([
      ['a1', '-b1', 'c1'],
      ['a2', '-b2', 'c2'],
      ['a3', '-b3', 'c3'],
    ]);
    const xml = await documentXml(editor);
    expect(xml.match(/<w:cellDel [^>]*w:author="Writer"/g)).toHaveLength(3);
    expect(revisionIds(xml).size).toBe(1);
  });

  for (const [where, expected] of [
    ['left', ['a', '+', 'b', 'c']],
    ['right', ['a', 'b', '+', 'c']],
  ] as const) {
    test(`Insert column ${where} marks the new column`, async () => {
      const { editor } = open(PLAIN);
      at(editor, 1, 1);
      run(editor, { type: 'insertColumn', where });
      expect(await cells(editor)).toEqual(
        [1, 2, 3].map((row) => expected.map((name) => (name === '+' ? '+' : `${name}${row}`)))
      );
      expect(revisionIds(await documentXml(editor)).size).toBe(1);
    });
  }

  test('text typed after an insertion goes into the new column as a suggestion', async () => {
    const { editor } = open(PLAIN);
    at(editor, 1, 1);
    run(editor, { type: 'insertColumn', where: 'right' });
    editor.surface!.type('new');
    const rows = await cells(editor);
    expect(rows.flat().filter((text) => text === '+new')).toHaveLength(1);
    expect(rows.map((row) => row[3])).toEqual(['c1', 'c2', 'c3']);
    expect(await documentXml(editor)).toMatch(/<w:ins [^>]*w:author="Writer"[^>]*><w:r>.*?new/s);
  });

  test('is one undo step, and redo brings the suggestion back', async () => {
    const { editor } = open(PLAIN);
    at(editor, 0, 0);
    run(editor, { type: 'deleteColumn' });
    const suggested = await cells(editor);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(await cells(editor)).toEqual(ORIGINAL);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(await cells(editor)).toEqual(suggested);
  });

  test('accept removes the deleted column, and reject restores the table', async () => {
    for (const [type, expected] of [
      ['acceptAllRevisions', ORIGINAL.map((row) => [row[0]!, row[2]!])],
      ['rejectAllRevisions', ORIGINAL],
    ] as const) {
      const { editor } = open(PLAIN);
      at(editor, 0, 1);
      run(editor, { type: 'deleteColumn' });
      expect(editor.exec({ type }).ok).toBe(true);
      expect(await cells(editor)).toEqual(expected);
      expect(await documentXml(editor)).not.toMatch(/<w:cell(Ins|Del)/);
    }
  });

  test('Delete column over several columns suggests each of them in one step', async () => {
    const { editor } = open(PLAIN);
    selectCellRectangle(editor.surface!, { row: 0, column: 0 }, { row: 1, column: 1 });
    run(editor, { type: 'deleteColumn' });
    expect(await cells(editor)).toEqual(ORIGINAL.map(([a, b, c]) => [`-${a}`, `-${b}`, c!]));
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(await cells(editor)).toEqual(ORIGINAL);
  });

  test('deleting your own suggested column takes it back', async () => {
    const { editor } = open(PLAIN);
    at(editor, 0, 2);
    run(editor, { type: 'insertColumn', where: 'right' });
    at(editor, 0, 3);
    run(editor, { type: 'deleteColumn' });
    expect(await cells(editor)).toEqual(ORIGINAL);
  });

  test('inserts on the visual side in a right-to-left table', async () => {
    const { editor } = open(table(ROWS, '<w:bidiVisual/>'));
    // The first column on the screen is the last one in the document.
    at(editor, 0, 0);
    run(editor, { type: 'insertColumn', where: 'left' });
    expect((await cells(editor))[0]).toEqual(['a1', 'b1', 'c1', '+']);
    at(editor, 0, 1);
    run(editor, { type: 'deleteColumn' });
    expect((await cells(editor))[0]).toEqual(['a1', 'b1', '-c1', '+']);
  });

  test('direct editing marks nothing', async () => {
    const { editor } = open(PLAIN, { mode: 'edit' });
    at(editor, 0, 1);
    run(editor, { type: 'deleteColumn' });
    expect(await cells(editor)).toEqual(ORIGINAL.map((row) => [row[0]!, row[2]!]));
    expect(await documentXml(editor)).not.toContain('<w:cellDel');
  });
});

describe('a column command with no tracked form', () => {
  const MERGED = table(
    tr(tc('ab1', '<w:gridSpan w:val="2"/>'), tc('c1')) + tr(tc('a2'), tc('b2'), tc('c2'))
  );

  test('names the merged cell, and leaves the table as it is', async () => {
    const { editor } = open(MERGED);
    at(editor, 1, 0);
    const before = await documentXml(editor);
    for (const command of [
      { type: 'deleteColumn' },
      { type: 'insertColumn', where: 'right' },
    ] as const satisfies readonly EditorCommand[]) {
      const refused = {
        ok: false,
        code: 'unsupported',
        reason: SUGGESTING_MERGED_COLUMN_REFUSAL,
      };
      expect(editor.can(command)).toMatchObject(refused);
      expect(editor.exec(command)).toMatchObject(refused);
    }
    expect(await documentXml(editor)).toBe(before);
  });

  test('works again beside the merged cell, and in direct editing', async () => {
    const { editor } = open(MERGED);
    at(editor, 1, 2);
    run(editor, { type: 'insertColumn', where: 'left' });
    expect(await cells(editor)).toEqual([
      ['ab1', '+', 'c1'],
      ['a2', 'b2', '+', 'c2'],
    ]);
    const direct = open(MERGED, { mode: 'edit' }).editor;
    at(direct, 1, 0);
    run(direct, { type: 'deleteColumn' });
    expect(await cells(direct)).toEqual([
      ['ab1', 'c1'],
      ['b2', 'c2'],
    ]);
  });

  test('a table with a row in a content control is refused, and stays as it is', async () => {
    const control = (row: string) => `<w:sdt><w:sdtPr/><w:sdtContent>${row}</w:sdtContent></w:sdt>`;
    const { editor } = open(
      table(
        tr(tc('a1'), tc('b1'), tc('c1')) +
          control(tr(tc('a2'), tc('b2'), tc('c2'))) +
          tr(tc('a3'), tc('b3'), tc('c3'))
      )
    );
    at(editor, 0, 1);
    for (const command of [
      { type: 'deleteColumn' },
      { type: 'insertColumn', where: 'left' },
      { type: 'insertColumn', where: 'right' },
    ] as const) {
      expect(editor.can(command)).toMatchObject({
        ok: false,
        reason: 'a row or cell inside a content control or custom XML prevents this table change',
      });
      expect(editor.exec(command).ok).toBe(false);
    }
    expect(await cells(editor)).toEqual(ORIGINAL);
  });

  test('a column already pending deletion is refused', () => {
    const { editor } = open(PLAIN);
    at(editor, 0, 1);
    run(editor, { type: 'deleteColumn' });
    at(editor, 0, 1);
    expect(editor.can({ type: 'deleteColumn' })).toMatchObject({
      ok: false,
      reason: 'the cells have a tracked change; accept or reject it first',
    });
  });

  test('no author, no suggestion and no direct edit', async () => {
    const { editor } = open(PLAIN, { author: '' });
    at(editor, 0, 1);
    for (const command of [
      { type: 'deleteColumn' },
      { type: 'insertColumn', where: 'right' },
    ] as const satisfies readonly EditorCommand[]) {
      expect(editor.exec(command)).toMatchObject({
        ok: false,
        reason: 'suggesting needs an author before it can propose a change',
      });
    }
    expect(await cells(editor)).toEqual(ORIGINAL);
  });
});

describe('Backspace over selected cells while suggesting', () => {
  const backspace = (container: HTMLElement) =>
    container
      .querySelector('.docx-pages')!
      .dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })
      );

  test('a whole column is suggested for deletion at once', async () => {
    const { editor, container } = open(PLAIN);
    selectCellRectangle(editor.surface!, { row: 0, column: 1 }, { row: 2, column: 1 });
    backspace(container);
    expect(await cells(editor)).toEqual(ORIGINAL.map(([a, b, c]) => [a!, `-${b}`, c!]));
  });

  test('whole columns with no tracked form lose their text as a suggestion, with no refusal', async () => {
    const { editor, container } = open(
      table(tr(tc('ab1', '<w:gridSpan w:val="2"/>'), tc('c1')) + tr(tc('a2'), tc('b2'), tc('c2')))
    );
    const refusals: unknown[] = [];
    editor.on('refusal', (refusal) => refusals.push(refusal));
    selectCellRectangle(editor.surface!, { row: 0, column: 0 }, { row: 1, column: 1 });
    expect(editor.can({ type: 'deleteColumn' })).toMatchObject({
      reason: SUGGESTING_MERGED_COLUMN_REFUSAL,
    });
    backspace(container);
    const xml = await documentXml(editor);
    expect(xml.match(/<w:tc>/g)).toHaveLength(5);
    expect(xml).not.toMatch(/<w:cellDel /);
    for (const text of ['ab1', 'a2', 'b2'])
      expect(xml).toMatch(new RegExp(`<w:del [^>]*><w:r><w:delText[^>]*>${text}</w:delText>`));
    expect(refusals).toEqual([]);
  });

  test('Delete entire column in the Delete cells dialog is a suggestion', async () => {
    const { editor, container } = open(PLAIN);
    const sessions: DeleteCellsSession[] = [];
    cleanups.push(editor.setDeleteCellsChrome({ onRequest: (session) => sessions.push(session) }));
    selectCellRectangle(editor.surface!, { row: 0, column: 0 }, { row: 1, column: 0 });
    backspace(container);
    expect(sessions[0]!.options).toEqual(['deleteRows', 'deleteColumns']);
    expect(sessions[0]!.apply('deleteColumns').ok).toBe(true);
    expect(await cells(editor)).toEqual(ORIGINAL.map(([a, b, c]) => [`-${a}`, b!, c!]));
  });

  test('the dialog gives the reason when a merged cell crosses the column', () => {
    const { editor, container } = open(
      table(
        tr(tc('ab1', '<w:gridSpan w:val="2"/>'), tc('c1')) +
          tr(tc('a2'), tc('b2'), tc('c2')) +
          tr(tc('a3'), tc('b3'), tc('c3'))
      )
    );
    const sessions: DeleteCellsSession[] = [];
    cleanups.push(editor.setDeleteCellsChrome({ onRequest: (session) => sessions.push(session) }));
    selectCellRectangle(editor.surface!, { row: 1, column: 0 }, { row: 2, column: 0 });
    backspace(container);
    expect(sessions[0]!.options).toEqual(['deleteRows']);
    expect(sessions[0]!.unavailable.deleteColumns).toBe(SUGGESTING_MERGED_COLUMN_REFUSAL);
  });
});
