// Inserting or deleting a table column while suggesting. A tracked column marks every cell of it
// with `w:cellIns` or `w:cellDel` (`CT_TrackChange`, ECMA-376 Part 1, 17.13.5.2 and 17.13.5.1).
// The editor does not write those marks, so it refuses the edit instead of applying it untracked.
// Inside the author's own proposed table the new structure joins that insertion.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import type { EditorCommand } from '../../contracts/editor.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { docx, selectCellRectangle } from './paginated-surface-fixtures.ts';
import { stubReviewModule } from './review-test-module.ts';

const REFUSAL =
  'suggesting cannot insert or delete a table column; stop suggesting to change the columns';

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const row = (n: number) => `<w:tr><w:tc>${p(`a${n}`)}</w:tc><w:tc>${p(`b${n}`)}</w:tc></w:tr>`;
const BODY =
  p('before') +
  '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
  `${row(1)}${row(2)}</w:tbl>${p('after')}`;

const COMMANDS: readonly { name: string; command: EditorCommand; columns: number }[] = [
  { name: 'insert left', command: { type: 'insertColumn', where: 'left' }, columns: 3 },
  { name: 'insert right', command: { type: 'insertColumn', where: 'right' }, columns: 3 },
  { name: 'delete', command: { type: 'deleteColumn' }, columns: 1 },
];

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

function mount(mode: 'editing' | 'suggesting', body = BODY) {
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
  expect(editor.setEditingMode(mode)).toMatchObject({ ok: true });
  const backspace = () =>
    container
      .querySelector('.docx-pages')!
      .dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })
      );
  return { editor, backspace };
}

async function documentXml(editor: DocxEditorInstance): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
}
const gridColumns = (xml: string) => xml.match(/<w:gridCol /g)?.length ?? 0;

describe('table columns while suggesting', () => {
  for (const { name, command, columns } of COMMANDS) {
    test(`${name} is refused with a reason and changes nothing`, async () => {
      const { editor } = mount('suggesting');
      selectCellRectangle(editor.surface!, { row: 0, column: 1 }, { row: 0, column: 1 });
      const before = await documentXml(editor);
      expect(editor.can(command)).toEqual({ ok: false, code: 'unsupported', reason: REFUSAL });
      expect(editor.exec(command)).toMatchObject({ ok: false, reason: REFUSAL });
      expect(await documentXml(editor)).toBe(before);
    });

    test(`${name} still works in editing mode`, async () => {
      const { editor } = mount('editing');
      selectCellRectangle(editor.surface!, { row: 0, column: 1 }, { row: 0, column: 1 });
      expect(editor.can(command)).toEqual({ ok: true });
      expect(editor.exec(command).ok).toBe(true);
      expect(gridColumns(await documentXml(editor))).toBe(columns);
    });

    test(`${name} joins the author's own proposed table`, async () => {
      const { editor } = mount('suggesting', p('after'));
      expect(editor.exec({ type: 'insertTable', rows: 2, cols: 2 }).ok).toBe(true);
      selectCellRectangle(editor.surface!, { row: 0, column: 1 }, { row: 0, column: 1 });
      expect(editor.exec(command).ok).toBe(true);
      expect(gridColumns(await documentXml(editor))).toBe(columns);
      expect(editor.exec({ type: 'rejectAllRevisions' }).ok).toBe(true);
      const xml = await documentXml(editor);
      expect(xml).not.toContain('<w:tbl>');
      expect(xml).toContain('after');
    });
  }

  test('Backspace over a whole column strikes its text and keeps the column', async () => {
    const { editor, backspace } = mount('suggesting');
    selectCellRectangle(editor.surface!, { row: 0, column: 1 }, { row: 1, column: 1 });
    const refusals: unknown[] = [];
    editor.on('refusal', (refusal) => refusals.push(refusal));
    backspace();
    const xml = await documentXml(editor);
    expect(gridColumns(xml)).toBe(2);
    for (const text of ['b1', 'b2'])
      expect(xml).toMatch(new RegExp(`<w:del [^>]*><w:r><w:delText>${text}</w:delText>`));
    // The key did its work, so it reports no refusal.
    expect(refusals).toEqual([]);
  });
});
