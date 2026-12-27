// Backspace over a block of selected cells. Whole rows and whole columns are deleted at once
// (`w:tr`, `CT_Row`, ECMA-376 Part 1 §17.4.78; `w:tc`, `CT_Tc`, §17.4.65). Any other block
// asks the host's Delete cells dialog: shift the cells left (the default) or up, or delete the
// rows or the columns that the block spans, as one undo step. With no dialog registered,
// Backspace clears the cells as Delete does.

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { paragraphTextFromLayout } from '../../layout/semantic-interaction.ts';
import { createDocxEditor } from '../docx-editor.ts';
import type { DeleteCellsSession } from '../popup-sessions.ts';
import { docx } from './paginated-surface-fixtures.ts';
import { stubReviewModule } from './review-test-module.ts';

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const row = (r: number) =>
  `<w:tr>${[1, 2].map((c) => `<w:tc>${p(`R${r}C${c} text`)}</w:tc>`).join('')}</w:tr>`;
const GRID = '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>';
const BODY =
  p('Before') + `<w:tbl>${GRID}${row(1)}${row(2)}${row(3)}${row(4)}</w:tbl>` + p('After');

function mount(options: { readonly chrome?: boolean } = {}) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: docx(BODY),
    author: 'Reviewer',
    modules: [stubReviewModule()],
  });
  const sessions: DeleteCellsSession[] = [];
  const unregister =
    options.chrome === false
      ? () => {}
      : editor.setDeleteCellsChrome({ onRequest: (session) => sessions.push(session) });
  cleanups.push(() => {
    unregister();
    editor.destroy();
    container.remove();
  });
  const surface = editor.surface!;
  const id = (text: string) => {
    const found = surface.session
      .paragraphIds()
      .find((paragraphId) => paragraphTextFromLayout(surface.layout(), paragraphId) === text);
    if (!found) throw new Error(`no paragraph ${text}`);
    return found;
  };
  const select = (from: string, to: string) =>
    surface.setSelection({
      anchor: { paragraphId: id(from), offset: 3 },
      head: { paragraphId: id(to), offset: 3 },
    });
  const backspace = () => {
    const event = new KeyboardEvent('keydown', {
      key: 'Backspace',
      bubbles: true,
      cancelable: true,
    });
    container.querySelector('.docx-pages')!.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const cells = async () => {
    const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
    return [...xml.matchAll(/<w:tr>(.*?)<\/w:tr>/g)].map((match) =>
      [...match[1]!.matchAll(/<w:tc>(.*?)<\/w:tc>/g)].map((cell) =>
        [...cell[1]!.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((t) => t[1]).join('')
      )
    );
  };
  return { editor, surface, select, backspace, cells, sessions };
}

const ORIGINAL = [
  ['R1C1 text', 'R1C2 text'],
  ['R2C1 text', 'R2C2 text'],
  ['R3C1 text', 'R3C2 text'],
  ['R4C1 text', 'R4C2 text'],
];

describe('Backspace over selected cells', () => {
  test('a block that is not whole rows or columns asks the Delete cells dialog', async () => {
    const { editor, select, backspace, cells, sessions } = mount();
    select('R1C1 text', 'R3C1 text');
    expect(backspace()).toBe(true);
    expect(sessions).toHaveLength(1);
    const session = sessions[0]!;
    expect(session.options).toEqual(['shiftLeft', 'shiftUp', 'deleteRows', 'deleteColumns']);
    expect(session.unavailable).toEqual({});
    expect(session.defaultOption).toBe('shiftLeft');
    // Nothing changes until the dialog answers.
    expect(await cells()).toEqual(ORIGINAL);

    expect(session.apply('deleteRows').ok).toBe(true);
    expect(session.signal.aborted).toBe(true);
    expect(await cells()).toEqual([['R4C1 text', 'R4C2 text']]);
    // One undo step restores the rows.
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(await cells()).toEqual(ORIGINAL);
    // An ended session refuses.
    expect(session.apply('deleteRows').ok).toBe(false);
  });

  test('Delete entire column removes the column that the block spans', async () => {
    const { select, backspace, cells, sessions } = mount();
    select('R1C1 text', 'R3C1 text');
    backspace();
    expect(sessions[0]!.apply('deleteColumns').ok).toBe(true);
    expect(await cells()).toEqual([['R1C2 text'], ['R2C2 text'], ['R3C2 text'], ['R4C2 text']]);
  });

  test('cancel changes nothing, and an option not offered is refused', async () => {
    const { select, backspace, cells, sessions } = mount();
    select('R1C1 text', 'R3C1 text');
    backspace();
    const session = sessions[0]!;
    expect(session.apply('shiftDown' as never)).toMatchObject({ ok: false, code: 'invalidArgs' });
    session.cancel();
    expect(session.signal.aborted).toBe(true);
    expect(await cells()).toEqual(ORIGINAL);
  });

  test('Shift cells left removes the cells and ends those rows early', async () => {
    const { editor, select, backspace, cells, sessions } = mount();
    select('R1C1 text', 'R3C1 text');
    backspace();
    expect(sessions[0]!.apply('shiftLeft').ok).toBe(true);
    expect(await cells()).toEqual([['R1C2 text'], ['R2C2 text'], ['R3C2 text'], ORIGINAL[3]]);
    const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
    expect(xml.match(/<w:gridAfter w:val="1"\/>/g)).toHaveLength(3);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(await cells()).toEqual(ORIGINAL);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(await cells()).toEqual([['R1C2 text'], ['R2C2 text'], ['R3C2 text'], ORIGINAL[3]]);
  });

  test('Shift cells up moves the content below up the column', async () => {
    const { editor, select, backspace, cells, sessions } = mount();
    select('R1C1 text', 'R2C1 text');
    backspace();
    expect(sessions[0]!.apply('shiftUp').ok).toBe(true);
    expect(await cells()).toEqual([
      ['R3C1 text', 'R1C2 text'],
      ['R4C1 text', 'R2C2 text'],
      ['', 'R3C2 text'],
      ['', 'R4C2 text'],
    ]);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(await cells()).toEqual(ORIGINAL);
  });

  test('suggesting mode offers only the rows and says why the rest cannot run', async () => {
    const { editor, select, backspace, sessions } = mount();
    expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
    select('R1C1 text', 'R3C1 text');
    backspace();
    const shift =
      'suggesting cannot shift cells; stop suggesting to shift them, or delete whole rows';
    const columns =
      'suggesting cannot insert or delete a table column; stop suggesting to change the columns';
    expect(sessions[0]!.options).toEqual(['deleteRows']);
    // The dialog shows the other options disabled, with the reason.
    expect(sessions[0]!.unavailable).toEqual({
      shiftLeft: shift,
      shiftUp: shift,
      deleteColumns: columns,
    });
    expect(sessions[0]!.defaultOption).toBe('deleteRows');
    expect(editor.can({ type: 'deleteCells', shift: 'left' })).toMatchObject({
      ok: false,
      reason: shift,
    });
  });

  test('a selection that changed while the dialog was open is refused', async () => {
    const { select, backspace, cells, sessions } = mount();
    select('R1C1 text', 'R3C1 text');
    backspace();
    select('R1C2 text', 'R2C2 text');
    expect(sessions[0]!.apply('deleteRows')).toMatchObject({ ok: false, code: 'unsupported' });
    expect(await cells()).toEqual(ORIGINAL);
  });

  test('whole rows are deleted at once', async () => {
    const { select, backspace, cells, sessions } = mount();
    select('R1C1 text', 'R2C2 text');
    expect(backspace()).toBe(true);
    expect(sessions).toHaveLength(0);
    expect(await cells()).toEqual(ORIGINAL.slice(2));
  });

  test('a whole column is deleted at once', async () => {
    const { select, backspace, cells, sessions } = mount();
    select('R1C1 text', 'R4C1 text');
    expect(backspace()).toBe(true);
    expect(sessions).toHaveLength(0);
    expect(await cells()).toEqual([['R1C2 text'], ['R2C2 text'], ['R3C2 text'], ['R4C2 text']]);
  });

  test('with no dialog registered, Backspace clears the cells', async () => {
    const { select, backspace, cells } = mount({ chrome: false });
    select('R1C1 text', 'R3C1 text');
    expect(backspace()).toBe(true);
    expect(await cells()).toEqual([
      ['', 'R1C2 text'],
      ['', 'R2C2 text'],
      ['', 'R3C2 text'],
      ['R4C1 text', 'R4C2 text'],
    ]);
  });

  test('viewing mode opens no dialog and changes nothing', async () => {
    const { editor, select, backspace, cells, sessions } = mount();
    expect(editor.exec({ type: 'setEditingMode', mode: 'viewing' }).ok).toBe(true);
    select('R1C1 text', 'R3C1 text');
    backspace();
    expect(sessions).toHaveLength(0);
    expect(await cells()).toEqual(ORIGINAL);
  });
});
