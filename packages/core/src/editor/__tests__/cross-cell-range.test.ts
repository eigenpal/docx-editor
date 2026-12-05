// A text range from inside one table cell into another cell selects the rectangle of cells
// between them, as a drag does (`w:tc`, `CT_Tc`, ECMA-376 Part 1 §17.4.65). Delete clears
// those cells and keeps the rows. Cut does the same, unless the cells are whole rows: then the
// cut removes the rows, as Delete row does. Before, the range deleted characters across the
// cells it crossed, so most of the selected cells kept their text.

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { paragraphTextFromLayout } from '../../layout/semantic-interaction.ts';
import { createDocxEditor } from '../docx-editor.ts';
import { docx } from './paginated-surface-fixtures.ts';

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const row = (r: number, cells = [1, 2]) =>
  `<w:tr>${cells.map((c) => `<w:tc>${p(`R${r}C${c} text`)}</w:tc>`).join('')}</w:tr>`;
const GRID = '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>';
const TABLE = `<w:tbl>${GRID}${row(1)}${row(2)}${row(3)}${row(4)}</w:tbl>`;
const NESTED =
  `<w:tbl>${GRID}<w:tr><w:tc>${p('Outer')}<w:tbl>${GRID}${row(9)}</w:tbl>${p('')}</w:tc>` +
  `<w:tc>${p('Side')}</w:tc></w:tr></w:tbl>`;

function mount(body: string) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: docx(body) });
  cleanups.push(() => {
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
  const select = (from: string, fromOffset: number, to: string, toOffset: number) =>
    surface.setSelection({
      anchor: { paragraphId: id(from), offset: fromOffset },
      head: { paragraphId: id(to), offset: toOffset },
    });
  const cells = async () => {
    const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
    return [...xml.matchAll(/<w:tr>(.*?)<\/w:tr>/g)].map((match) =>
      [...match[1]!.matchAll(/<w:tc>(.*?)<\/w:tc>/g)].map((cell) =>
        [...cell[1]!.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((t) => t[1]).join('')
      )
    );
  };
  return { editor, surface, select, cells, id };
}

describe('a text range across table cells', () => {
  test('selects the rectangle of cells, and Delete clears them and keeps the rows', async () => {
    const { surface, select, cells } = mount(p('Before') + TABLE + p('After'));
    select('R1C1 text', 3, 'R3C1 text', 3);
    const rectangle = surface.state().cellSelection;
    expect(rectangle?.rows).toEqual({ from: 0, to: 2 });
    expect(rectangle?.columns).toEqual({ from: 0, to: 0 });
    surface.deleteForward();
    expect(await cells()).toEqual([
      ['', 'R1C2 text'],
      ['', 'R2C2 text'],
      ['', 'R3C2 text'],
      ['R4C1 text', 'R4C2 text'],
    ]);
  });

  test('a range into another column takes every column between, and Cut removes those whole rows', async () => {
    const { editor, select, cells } = mount(p('Before') + TABLE + p('After'));
    select('R3C2 text', 2, 'R1C1 text', 3);
    expect(editor.exec({ type: 'cut' }).ok).toBe(true);
    expect(await cells()).toEqual([['R4C1 text', 'R4C2 text']]);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect((await cells())[0]).toEqual(['R1C1 text', 'R1C2 text']);
  });

  test('Shift+Down out of a cell selects whole cells', () => {
    const { surface, select } = mount(p('Before') + TABLE + p('After'));
    select('R1C1 text', 3, 'R1C1 text', 3);
    surface.navigate('down', true);
    surface.navigate('down', true);
    expect(surface.state().cellSelection?.cellIds.length).toBeGreaterThan(1);
  });

  test('stays a text range inside one cell, from outside the table, and into a nested table', () => {
    const { surface, select } = mount(p('Before') + TABLE + p('After') + NESTED);
    select('R2C1 text', 1, 'R2C1 text', 4);
    expect(surface.state().cellSelection).toBeNull();
    select('Before', 2, 'R2C1 text', 3);
    expect(surface.state().cellSelection).toBeNull();
    select('Outer', 2, 'R9C1 text', 3);
    expect(surface.state().cellSelection).toBeNull();
  });
});
