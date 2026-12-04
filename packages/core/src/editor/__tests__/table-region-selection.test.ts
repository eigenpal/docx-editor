// `selectTableRegion` for a cell, a row, a column, and the whole table: a cell selection of
// the cells, rows, or grid columns that the selection touches. Merged cells widen the region.

import { afterEach, describe, expect, test } from 'bun:test';
import { createDocxEditor } from '../docx-editor.ts';
import { paragraphTextFromLayout } from '../../layout/semantic-interaction.ts';
import { docx, selectCellRectangle } from './paginated-surface-fixtures.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
});

const cell = (text: string, extra = '') =>
  `<w:tc>${extra ? `<w:tcPr>${extra}</w:tcPr>` : ''}<w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
const GRID =
  '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>';
const TABLE =
  `<w:tbl>${GRID}` +
  `<w:tr>${cell('a1')}${cell('b1')}${cell('c1')}</w:tr>` +
  `<w:tr>${cell('a2')}${cell('b2')}${cell('c2')}</w:tr>` +
  `<w:tr>${cell('a3')}${cell('b3')}${cell('c3')}</w:tr></w:tbl>`;

interface TreeNode {
  readonly kind: string;
  readonly id: string;
  readonly children?: readonly TreeNode[];
}

function mount(body: string) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: docx(body) });
  cleanups.push(() => {
    editor.destroy();
    container.remove();
  });
  const surface = editor.surface!;
  const idOf = (text: string) =>
    surface.session
      .paragraphIds()
      .find((id) => paragraphTextFromLayout(surface.layout(), id) === text)!;
  const caretIn = (text: string, end?: string) => {
    surface.setSelection({
      anchor: { paragraphId: idOf(text), offset: 0 },
      head: { paragraphId: idOf(end ?? text), offset: 1 },
    });
  };
  /** The first paragraph's text of each selected cell, in selection order. */
  const selectedTexts = () => {
    const firstText = new Map<string, string>();
    const walk = (node: TreeNode, cellId: string | null): void => {
      if (node.kind === 'textValue') return;
      const own = node.kind === 'tableCell' ? node.id : cellId;
      if (node.kind === 'paragraph' && own && !firstText.has(own))
        firstText.set(own, paragraphTextFromLayout(surface.layout(), node.id));
      for (const child of node.children ?? []) walk(child, own);
    };
    walk(surface.session.part().root as unknown as TreeNode, null);
    return (surface.state().cellSelection?.cellIds ?? []).map((id) => firstText.get(id) ?? '?');
  };
  const select = (region: 'cell' | 'row' | 'column' | 'table') =>
    editor.exec({ type: 'selectTableRegion', region });
  return { editor, surface, caretIn, select, selectedTexts };
}

describe('selectTableRegion', () => {
  test('cell, row, and column from a caret', () => {
    const m = mount(`<w:p/>${TABLE}<w:p/>`);
    m.caretIn('b2');
    expect(m.select('cell')).toMatchObject({ ok: true });
    expect(m.selectedTexts()).toEqual(['b2']);
    m.caretIn('b2');
    expect(m.select('row')).toMatchObject({ ok: true });
    expect(m.selectedTexts()).toEqual(['a2', 'b2', 'c2']);
    m.caretIn('b2');
    expect(m.select('column')).toMatchObject({ ok: true });
    expect(m.selectedTexts()).toEqual(['b1', 'b2', 'b3']);
    m.caretIn('b2');
    expect(m.select('table')).toMatchObject({ ok: true });
    expect(m.selectedTexts()).toHaveLength(9);
  });

  test('a range across cells selects the rows or columns it touches', () => {
    const m = mount(`<w:p/>${TABLE}<w:p/>`);
    m.caretIn('a1', 'b2');
    expect(m.select('cell')).toMatchObject({ ok: true });
    expect(m.selectedTexts()).toEqual(['a1', 'b1', 'a2', 'b2']);
    m.caretIn('a1', 'b2');
    m.select('row');
    expect(m.selectedTexts()).toEqual(['a1', 'b1', 'c1', 'a2', 'b2', 'c2']);
    m.caretIn('a1', 'b2');
    m.select('column');
    expect(m.selectedTexts()).toEqual(['a1', 'b1', 'a2', 'b2', 'a3', 'b3']);
  });

  test('a cell selection widens to whole rows and columns', () => {
    const m = mount(`<w:p/>${TABLE}<w:p/>`);
    selectCellRectangle(m.surface, { row: 2, column: 2 }, { row: 2, column: 2 });
    m.select('row');
    expect(m.selectedTexts()).toEqual(['a3', 'b3', 'c3']);
    selectCellRectangle(m.surface, { row: 2, column: 2 }, { row: 2, column: 2 });
    m.select('column');
    expect(m.selectedTexts()).toEqual(['c1', 'c2', 'c3']);
  });

  test('merged cells widen the region', () => {
    const merged =
      `<w:tbl>${GRID}` +
      `<w:tr>${cell('a1')}${cell('b1', '<w:gridSpan w:val="2"/>')}</w:tr>` +
      `<w:tr>${cell('a2')}${cell('b2')}${cell('c2')}</w:tr></w:tbl>`;
    const m = mount(`<w:p/>${merged}<w:p/>`);
    m.caretIn('c2');
    m.select('column');
    expect(m.selectedTexts()).toEqual(['b1', 'b2', 'c2']);
  });

  test('refuses outside a table and for an unknown region; runs while viewing', () => {
    const m = mount(`<w:p><w:r><w:t>x</w:t></w:r></w:p>${TABLE}<w:p/>`);
    m.caretIn('x');
    expect(m.editor.can({ type: 'selectTableRegion', region: 'row' }).ok).toBe(false);
    expect(m.editor.can({ type: 'selectTableRegion', region: 'diagonal' as never })).toMatchObject({
      ok: false,
      code: 'invalidArgs',
    });
    expect(m.editor.setEditingMode('viewing')).toMatchObject({ ok: true });
    m.caretIn('b2');
    expect(m.select('row')).toMatchObject({ ok: true });
    expect(m.selectedTexts()).toEqual(['a2', 'b2', 'c2']);
  });
});
