// Deleting rows and whole tables while suggesting. A deleted row is one suggestion on the row
// (`w:trPr/w:del`, ECMA-376 Part 1 §17.13.5.12). A table has no deletion mark of its own, so its
// deletion marks each row, and the table goes when they are accepted. A row or a table that is
// only the author's own suggestion goes at once (`w:trPr/w:ins`, §17.13.5.17).
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import type { EditorCommand } from '../../contracts/editor.ts';
import { revisionItemsOf } from '../../store/index.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { SUGGESTING_WRAPPED_ROWS_DELETION, TABLE_LOCKED_REASON } from '../table-command-refusal.ts';
import { docx, selectCellRectangle } from './paginated-surface-fixtures.ts';
import { stubReviewModule } from './review-test-module.ts';
import { cards, decide, suggestingTables } from './suggesting-cell-format-fixtures.ts';

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const tc = (content: string) => `<w:tc>${content.startsWith('<') ? content : p(content)}</w:tc>`;
const tr = (cells: readonly string[], trPr = '') =>
  `<w:tr>${trPr && `<w:trPr>${trPr}</w:trPr>`}${cells.map(tc).join('')}</w:tr>`;
const table = (...rows: string[]) =>
  '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
  `${rows.join('')}</w:tbl>`;
const mark = (name: 'ins' | 'del', author: string, id = 90) =>
  `<w:${name} w:id="${id}" w:author="${author}" w:date="2026-01-01T00:00:00Z"/>`;
const A = tr(['a1', 'a2']);
const B = tr(['b1', 'b2']);
const C = tr(['c1', 'c2']);
const BODY = p('before') + table(A, B, C) + p('after');
const LOCKED = `<w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>${p('b2')}</w:sdtContent></w:sdt>`;

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

function open(body = BODY, mode: 'suggest' | 'edit' = 'suggest') {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: docx(body),
    author: 'Writer',
    modules: [stubReviewModule()],
  });
  cleanups.push(() => {
    editor.destroy();
    container.remove();
  });
  if (!editor.surface) throw new Error('surface failed to mount');
  editor.surface.setEditingMode(mode);
  return editor;
}

async function bodyXml(editor: DocxEditorInstance): Promise<string> {
  const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
  return xml.replace(/.*<w:body>/s, '').replace(/<w:sectPr.*/s, '');
}

/**
 * The document as lines: a paragraph as its text, and a row as its marks and its cells. Struck
 * text reads `~text~`, and inserted text reads `^text^`.
 */
async function outline(editor: DocxEditorInstance): Promise<string[]> {
  const xml = await bodyXml(editor);
  const text = (part: string) =>
    [...part.matchAll(/(<w:ins [^>]*>)?<w:r>(?:<w:rPr>.*?<\/w:rPr>)?<w:(t|delText)[^>]*>([^<]*)</g)]
      .map(([, ins, name, value]) =>
        name === 'delText' ? `~${value}~` : ins ? `^${value}^` : value
      )
      .join('');
  const lines: string[] = [];
  for (const [block, row] of xml.matchAll(/<w:tr\b[^>]*>(.*?)<\/w:tr>|<w:p\b.*?<\/w:p>/gs)) {
    if (row === undefined) {
      lines.push(text(block));
      continue;
    }
    const trPr = /<w:trPr>(.*?)<\/w:trPr>/s.exec(row)?.[1] ?? '';
    const marks = `${/<w:ins /.test(trPr) ? '+' : ''}${/<w:del /.test(trPr) ? '-' : ''}`;
    const cells = [...row.matchAll(/<w:tc>(.*?)<\/w:tc>/gs)].map((cell) => text(cell[1]!));
    lines.push(`${marks}[${cells.join('|')}]`);
  }
  return lines;
}

const select = (editor: DocxEditorInstance, from: number, to = from, columns = [0, 1]) =>
  selectCellRectangle(
    editor.surface!,
    { row: from, column: columns[0]! },
    { row: to, column: columns[1]! }
  );
/** Selects from an offset in one paragraph to an offset in another, by paragraph number. */
const range = (editor: DocxEditorInstance, from: [number, number], to: [number, number]) => {
  const ids = editor.surface!.session.paragraphIds();
  editor.surface!.setSelection({
    anchor: { paragraphId: ids.at(from[0])!, offset: from[1] },
    head: { paragraphId: ids.at(to[0])!, offset: to[1] },
  });
};
const run = (editor: DocxEditorInstance, command: EditorCommand) => {
  expect(editor.can(command)).toEqual({ ok: true });
  expect(editor.exec(command).ok).toBe(true);
};
const ORIGINAL = ['before', '[a1|a2]', '[b1|b2]', '[c1|c2]', 'after'];
const SUGGESTED = ['before', '-[a1|a2]', '-[b1|b2]', '-[c1|c2]', 'after'];

describe('deleting a whole table while suggesting', () => {
  const gestures: readonly [string, (editor: DocxEditorInstance) => void][] = [
    [
      'Delete table',
      (editor) => (select(editor, 1, 1, [0, 0]), run(editor, { type: 'deleteTable' })),
    ],
    [
      'Delete row over every row',
      (editor) => (select(editor, 0, 2), run(editor, { type: 'deleteRow' })),
    ],
    [
      'Delete column over every column',
      (editor) => (select(editor, 0, 0), run(editor, { type: 'deleteColumn' })),
    ],
    [
      'Backspace on the selected table',
      (editor) => (select(editor, 0, 2), editor.surface!.deleteBackward()),
    ],
    ['a cut of every row', (editor) => (select(editor, 0, 2), run(editor, { type: 'cut' }))],
  ];
  for (const [name, gesture] of gestures) {
    test(`${name} marks every row, and accept and reject resolve them`, async () => {
      const editor = open();
      gesture(editor);
      expect(await outline(editor)).toEqual(SUGGESTED);
      const xml = await bodyXml(editor);
      // One mark for each row, and nothing on its cells or its text.
      expect(xml.match(/<w:(?:del|ins|cellDel|cellIns) /g)).toHaveLength(3);
      expect(xml.match(/<w:del [^>]*w:author="Writer"/g)).toHaveLength(3);

      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(await outline(editor)).toEqual(ORIGINAL);
      expect(editor.exec({ type: 'redo' }).ok).toBe(true);
      expect(await outline(editor)).toEqual(SUGGESTED);

      expect(editor.exec({ type: 'rejectAllRevisions' }).ok).toBe(true);
      expect(await outline(editor)).toEqual(ORIGINAL);
      gesture(editor);
      expect(editor.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
      expect(await outline(editor)).toEqual(['before', 'after']);
    });
  }

  test('takes a table inside a cell with it, as one suggestion', async () => {
    const inner = table(tr(['i1', 'i2']), tr(['j1', 'j2'])) + p('b2');
    const editor = open(p('before') + table(A, tr(['b1', inner]), C) + p('after'));
    const original = await bodyXml(editor);
    select(editor, 0, 0, [0, 0]);
    run(editor, { type: 'deleteTable' });
    expect((await bodyXml(editor)).match(/<w:trPr><w:del /g)).toHaveLength(5);
    const cards = revisionItemsOf(editor.surface!.session.part());
    expect(cards).toHaveLength(1);
    expect(editor.exec({ type: 'rejectAllRevisions' }).ok).toBe(true);
    expect((await bodyXml(editor)).replaceAll('<w:trPr/>', '')).toBe(original);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(editor.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
    expect(await outline(editor)).toEqual(['before', 'after']);
  });

  test('content controls around the inner table or its rows keep it one suggestion', async () => {
    const control = (content: string) =>
      `<w:sdt><w:sdtPr/><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
    const row = tr(['i1', 'i2']);
    for (const inner of [
      control(table(row, tr(['j1', 'j2']))),
      table(row, control(tr(['j1', 'j2']))),
    ]) {
      const tables = suggestingTables();
      cleanups.push(tables.cleanup);
      const body = table(A, tr(['b1', inner + p('b2')]));
      for (const action of ['accept', 'reject'] as const) {
        const editor = tables.open(body);
        const original = await bodyXml(editor);
        select(editor, 0, 0, [0, 0]);
        run(editor, { type: 'deleteTable' });
        expect((await bodyXml(editor)).match(/<w:trPr><w:del /g)).toHaveLength(4);
        decide(editor, action, 'structural');
        if (action === 'accept') expect(await outline(editor)).toEqual(['before', 'after']);
        else expect((await bodyXml(editor)).replaceAll('<w:trPr/>', '')).toBe(original);
      }
    }
  });

  test('Backspace on a whole table in a header deletes it there', async () => {
    for (const mode of ['edit', 'suggest'] as const) {
      const editor = open(BODY, 'edit');
      const run = (command: EditorCommand) =>
        expect(editor.exec(command), command.type).toMatchObject({ ok: true });
      run({ type: 'editHeaderFooter', position: 'header' });
      run({ type: 'insertTable', rows: 2, cols: 2 });
      run({ type: 'selectTableRegion', region: 'table' });
      editor.surface!.setEditingMode(mode);
      editor.surface!.deleteBackward();
      const files = unzipSync(new Uint8Array(await editor.save()));
      const name = Object.keys(files).find((path) => /header\d*\.xml$/.test(path))!;
      const header = strFromU8(files[name]!);
      expect(header.match(/<w:tr\b/g) ?? []).toHaveLength(mode === 'edit' ? 0 : 2);
      expect(header.match(/<w:trPr><w:del /g) ?? []).toHaveLength(mode === 'edit' ? 0 : 2);
      expect(await outline(editor)).toEqual(['before', '[a1|a2]', '[b1|b2]', '[c1|c2]', 'after']);
    }
  });

  test('a table inside a cell is one suggestion on its own', async () => {
    const tables = suggestingTables();
    cleanups.push(tables.cleanup);
    const inner = table(tr(['i1', 'i2']), tr(['j1', 'j2']), tr(['k1', 'k2'])) + p('b2');
    const body = table(A, tr(['b1', inner]));
    for (const type of ['deleteTable', 'deleteRow'] as const)
      for (const action of ['accept', 'reject'] as const) {
        const editor = tables.open(body);
        const original = await bodyXml(editor);
        const { surface } = editor;
        const texts = surface!.session.paragraphIds();
        // The paragraphs are: before, a1, a2, b1, i1, i2, j1, j2, k1, k2, b2, after.
        surface!.setSelection({
          anchor: { paragraphId: texts[4]!, offset: 0 },
          head: { paragraphId: texts[type === 'deleteTable' ? 4 : 9]!, offset: 0 },
        });
        run(editor, { type });
        expect((await bodyXml(editor)).match(/<w:trPr><w:del /g)).toHaveLength(3);
        decide(editor, action, 'structural');
        const xml = await bodyXml(editor);
        if (action === 'reject') expect(xml.replaceAll('<w:trPr/>', '')).toBe(original);
        else {
          expect(xml.match(/<w:tbl>/g)).toHaveLength(1);
          expect(xml).toContain('b2');
        }
      }
  });

  test("another author's suggested table has one card for each author", async () => {
    const inserted = (cells: string[], id: number) => tr(cells, mark('ins', 'Other', id));
    const editor = open(
      p('before') + table(inserted(['a1', 'a2'], 90), inserted(['b1', 'b2'], 91)) + p('after')
    );
    expect(cards(editor)).toHaveLength(1);
    select(editor, 0, 0, [0, 0]);
    run(editor, { type: 'deleteTable' });
    expect(await outline(editor)).toEqual(['before', '+-[a1|a2]', '+-[b1|b2]', 'after']);
    expect(cards(editor).map((card) => card.author)).toEqual(['Other', 'Writer']);
  });

  test('a row with no cells goes with the table', async () => {
    const empty = '<w:tr/>';
    for (const rows of [
      [empty, A, B],
      [A, empty, B],
      [A, B, empty],
      [empty, empty, A],
    ])
      for (const overRange of [false, true]) {
        const editor = open(p('before') + table(...rows) + p('after'));
        range(editor, overRange ? [0, 6] : [1, 0], overRange ? [-1, 0] : [1, 0]);
        if (overRange) editor.surface!.deleteBackward();
        else run(editor, { type: 'deleteTable' });
        expect((await bodyXml(editor)).match(/<w:trPr><w:del /g)).toHaveLength(3);
        expect(editor.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
        expect((await outline(editor)).join('')).toBe('beforeafter');
      }
  });

  test('a row inside a content control is refused with its reason', async () => {
    const wrapped = `<w:sdt><w:sdtPr/><w:sdtContent>${B}</w:sdtContent></w:sdt>`;
    const editor = open(p('before') + table(A, wrapped, C) + p('after'));
    const original = await bodyXml(editor);
    select(editor, 0, 0, [0, 0]);
    expect(editor.can({ type: 'deleteTable' })).toEqual({
      ok: false,
      code: 'unsupported',
      reason: SUGGESTING_WRAPPED_ROWS_DELETION,
    });
    expect(editor.exec({ type: 'deleteTable' }).ok).toBe(false);
    expect(await bodyXml(editor)).toBe(original);
  });

  test('a proposed row cannot withdraw an existing wrapped row', async () => {
    const proposed = tr(['new', 'row'], mark('ins', 'Writer'));
    for (const existing of [
      `<w:customXml w:element="item">${B}</w:customXml>`,
      `<w:sdt><w:sdtPr/><w:sdtContent>${B}</w:sdtContent></w:sdt>`,
    ]) {
      const editor = open(p('before') + table(proposed, existing) + p('after'));
      const original = await bodyXml(editor);
      select(editor, 0, 0, [0, 0]);
      const command = { type: 'deleteTable' } as const;
      expect(editor.can(command)).toMatchObject({
        ok: false,
        reason: SUGGESTING_WRAPPED_ROWS_DELETION,
      });
      expect(editor.exec(command).ok).toBe(false);
      expect(await bodyXml(editor)).toBe(original);
      expect(editor.exec({ type: 'rejectAllRevisions' }).ok).toBe(true);
      expect(await outline(editor)).toEqual(['before', '[b1|b2]', 'after']);
    }
  });

  test('text typed next goes after the table, not into a deleted row', async () => {
    const editor = open();
    select(editor, 1, 1, [0, 0]);
    run(editor, { type: 'deleteTable' });
    editor.surface!.type('new ');
    expect(await outline(editor)).toEqual([...SUGGESTED.slice(0, -1), '^new ^after']);
  });

  test('keeps the deletions that another participant suggested', async () => {
    const editor = open(
      p('before') + table(A, tr(['b1', 'b2'], mark('del', 'Other')), C) + p('after')
    );
    select(editor, 0, 0, [0, 0]);
    run(editor, { type: 'deleteTable' });
    expect(await outline(editor)).toEqual(SUGGESTED);
    const authors = [...(await bodyXml(editor)).matchAll(/<w:del [^>]*w:author="(\w+)"/g)];
    expect(authors.map((match) => match[1])).toEqual(['Writer', 'Other', 'Writer']);
  });

  test('is refused with a reason when every row is marked already', async () => {
    const editor = open();
    select(editor, 0, 2);
    run(editor, { type: 'deleteTable' });
    for (const type of ['deleteTable', 'deleteRow', 'deleteColumn'] as const) {
      select(editor, 0, 2);
      expect(editor.can({ type })).toEqual({
        ok: false,
        code: 'unsupported',
        reason: 'the cells have a tracked change; accept or reject it first',
      });
    }
    editor.surface!.deleteBackward();
    expect(await outline(editor)).toEqual(SUGGESTED);
  });

  test("takes back the author's own suggested table", async () => {
    for (const gesture of gestures) {
      const editor = open(p('before') + p('after'));
      range(editor, [0, 6], [0, 6]);
      run(editor, { type: 'insertTable', rows: 3, cols: 2 });
      expect((await outline(editor)).filter((line) => line.startsWith('+['))).toHaveLength(3);
      gesture[1](editor);
      expect(await bodyXml(editor)).not.toContain('<w:tbl>');
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(await bodyXml(editor)).toContain('<w:tbl>');
    }
  });

  test('a locked control refuses the command, and Backspace strikes the other text', async () => {
    const editor = open(p('before') + table(A, tr(['b1', LOCKED]), C) + p('after'));
    select(editor, 0, 2);
    for (const type of ['deleteTable', 'deleteRow'] as const)
      expect(editor.can({ type })).toEqual({
        ok: false,
        code: 'locked',
        reason: TABLE_LOCKED_REASON,
      });
    editor.surface!.deleteBackward();
    expect((await outline(editor)).join()).not.toContain('-[');
  });
});

describe('deleting a range that holds a table while suggesting', () => {
  test('marks the rows and strikes the text around them', async () => {
    const editor = open();
    range(editor, [0, 3], [-1, 2]);
    editor.surface!.deleteBackward();
    expect(await outline(editor)).toEqual([
      'bef~ore~',
      '-[a1|a2]',
      '-[b1|b2]',
      '-[c1|c2]',
      '~af~ter',
    ]);
    expect(editor.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
    expect(await outline(editor)).toEqual(['bef', 'ter']);
  });

  test('typed text goes into the paragraph after the table', async () => {
    const editor = open();
    range(editor, [0, 0], [-1, 5]);
    editor.surface!.type('new');
    expect(await outline(editor)).toEqual([
      '~before~',
      '-[a1|a2]',
      '-[b1|b2]',
      '-[c1|c2]',
      '~after~^new^',
    ]);
  });

  test('typed text over a range that ends in the table goes before it', async () => {
    const editor = open();
    range(editor, [0, 3], [-2, 2]);
    editor.surface!.type('x');
    editor.surface!.type('y');
    expect(await outline(editor)).toEqual([
      'bef~ore~^xy^',
      '-[a1|a2]',
      '-[b1|b2]',
      '-[c1|c2]',
      'after',
    ]);
  });

  test('typed text over a range that starts in the table goes after it', async () => {
    const editor = open();
    range(editor, [1, 0], [-1, 2]);
    editor.surface!.type('xy');
    expect(await outline(editor)).toEqual([
      'before',
      '-[a1|a2]',
      '-[b1|b2]',
      '-[c1|c2]',
      '~af~^xy^ter',
    ]);
  });

  test('a table that the range holds only in part keeps its rows', async () => {
    const editor = open();
    range(editor, [0, 3], [2, 2]);
    editor.surface!.deleteBackward();
    expect(await outline(editor)).toEqual([
      'bef~ore~',
      '[~a1~|~a2~]',
      '[b1|b2]',
      '[c1|c2]',
      'after',
    ]);
  });

  test('a row with a locked control keeps the table, and the text is struck', async () => {
    const editor = open(p('before') + table(A, tr(['b1', LOCKED])) + p('after'));
    range(editor, [0, 3], [-1, 2]);
    editor.surface!.deleteBackward();
    expect((await outline(editor)).join()).not.toContain('-[');
  });
});

describe('deleting rows while suggesting', () => {
  test('one mark on the row, and the last row can go too', async () => {
    const editor = open();
    for (const row of [1, 0, 2]) {
      select(editor, row, row, [0, 0]);
      run(editor, { type: 'deleteRow' });
    }
    expect(await outline(editor)).toEqual(SUGGESTED);
    expect((await bodyXml(editor)).match(/<w:(?:del|ins|cellDel|cellIns) /g)).toHaveLength(3);
  });

  test('a selection with a marked row marks the rows that are left', async () => {
    const editor = open();
    select(editor, 0, 0);
    run(editor, { type: 'deleteRow' });
    select(editor, 0, 1);
    run(editor, { type: 'deleteRow' });
    expect(await outline(editor)).toEqual(['before', '-[a1|a2]', '-[b1|b2]', '[c1|c2]', 'after']);
  });

  test('an inserted row has one mark, and deleting it takes it back', async () => {
    const editor = open();
    select(editor, 0, 0, [0, 0]);
    run(editor, { type: 'insertRow', where: 'below' });
    editor.surface!.type('new');
    expect(await outline(editor)).toEqual([
      'before',
      '[a1|a2]',
      '+[^new^|]',
      '[b1|b2]',
      '[c1|c2]',
      'after',
    ]);
    expect(await bodyXml(editor)).not.toContain('<w:cellIns ');
    select(editor, 1, 1, [0, 0]);
    run(editor, { type: 'deleteRow' });
    expect(await outline(editor)).toEqual(ORIGINAL);
  });

  test("another author's inserted row takes a deletion on top", async () => {
    const editor = open(
      p('before') + table(A, tr(['b1', 'b2'], mark('ins', 'Other'))) + p('after')
    );
    select(editor, 1, 1, [0, 0]);
    run(editor, { type: 'deleteRow' });
    expect(await outline(editor)).toEqual(['before', '[a1|a2]', '+-[b1|b2]', 'after']);
    expect(await bodyXml(editor)).toMatch(
      /<w:trPr><w:ins [^>]*w:author="Other"[^>]*\/><w:del [^>]*w:author="Writer"[^>]*\/><\/w:trPr>/
    );
  });
});
