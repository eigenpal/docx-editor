// Typing over a cell rectangle (ECMA-376 Part 1, 17.4.65 tc) replaces the FIRST selected cell
// in document order and leaves the other cells unchanged. Delete clears every selected cell to
// one empty paragraph. Plain paste fills every selected cell (paste-over-cells.test.ts).

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { paragraphTextOf } from '../../store/store/tree-ops.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { docx, selectCellRectangle } from './paginated-surface-fixtures.ts';

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const tc = (content: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${content}</w:tc>`;
const TABLE =
  '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
  `<w:tr>${tc(p('A1') + p('A1b'))}${tc(p('B1'))}</w:tr>` +
  `<w:tr>${tc(p('A2'))}${tc(p('B2') + p('B2b'))}</w:tr>` +
  '</w:tbl>';
const BODY = p('Before') + TABLE + p('After');

function mount(options: { author?: string } = {}): PaginatedSurface {
  const container = document.createElement('div');
  const result = mountPaginatedSurface(container, docx(BODY), { scale: 1, ...options });
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  return result.surface;
}

/** Each cell's paragraph texts, row by row: `[['A1', 'A1b'], ['B1']], ...`. */
function cells(surface: PaginatedSurface): string[][][] {
  const part = surface.session.part();
  const table = surface
    .layout()
    .pages.flatMap((page) => page.fragments)
    .find((fragment) => fragment.kind === 'table');
  if (!table || table.kind !== 'table') throw new Error('no table');
  return table.rows.map((row) =>
    row.cells.map((cell) =>
      cell.blocks.flatMap((block) =>
        block.kind === 'paragraph' ? [paragraphTextOf(part, block.paragraphId)] : []
      )
    )
  );
}

describe('typing over a cell rectangle', () => {
  test('replaces the first cell only, and its paragraphs become one', () => {
    const surface = mount();
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 1, column: 1 });
    surface.type('MK');
    expect(cells(surface)).toEqual([
      [['MK'], ['B1']],
      [['A2'], ['B2', 'B2b']],
    ]);
    surface.undo();
    expect(cells(surface)).toEqual([
      [['A1', 'A1b'], ['B1']],
      [['A2'], ['B2', 'B2b']],
    ]);
  });

  test('a selection dragged from the last cell still replaces the first cell', () => {
    const surface = mount();
    selectCellRectangle(surface, { row: 1, column: 1 }, { row: 1, column: 0 });
    surface.type('MK');
    expect(cells(surface)).toEqual([
      [['A1', 'A1b'], ['B1']],
      [['MK'], ['B2', 'B2b']],
    ]);
  });

  test('a column selection replaces its top cell', () => {
    const surface = mount();
    selectCellRectangle(surface, { row: 0, column: 1 }, { row: 1, column: 1 });
    surface.type('X');
    expect(cells(surface)).toEqual([
      [['A1', 'A1b'], ['X']],
      [['A2'], ['B2', 'B2b']],
    ]);
  });

  test('Enter replaces the first cell only', () => {
    const surface = mount();
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 1, column: 1 });
    surface.splitParagraph();
    expect(cells(surface)).toEqual([
      [['', ''], ['B1']],
      [['A2'], ['B2', 'B2b']],
    ]);
  });

  test('suggesting mode strikes the first cell only', () => {
    const surface = mount({ author: 'Reviewer' });
    surface.setEditingMode('suggest');
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 1, column: 1 });
    surface.type('MK');
    const xml = JSON.stringify(surface.session.part().root);
    // Only A1's two paragraphs hold struck text; the other cells hold no revision.
    expect(cells(surface)).toEqual([
      [['A1', 'A1bMK'], ['B1']],
      [['A2'], ['B2', 'B2b']],
    ]);
    expect(xml.match(/"localName":"del"/g)?.length).toBe(2);
  });
});

describe('Delete over a cell rectangle', () => {
  test('clears every selected cell to one empty paragraph', () => {
    const surface = mount();
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 1, column: 1 });
    surface.deleteForward();
    expect(cells(surface)).toEqual([
      [[''], ['']],
      [[''], ['']],
    ]);
  });

  test('leaves cells outside the rectangle alone', () => {
    const surface = mount();
    selectCellRectangle(surface, { row: 0, column: 1 }, { row: 1, column: 1 });
    surface.deleteForward();
    expect(cells(surface)).toEqual([
      [['A1', 'A1b'], ['']],
      [['A2'], ['']],
    ]);
  });
});

describe('the caret after a rectangle edit', () => {
  test('Delete from a drag that began in a joined paragraph lands in the first cell', () => {
    const surface = mount();
    selectCellRectangle(surface, { row: 1, column: 1 }, { row: 0, column: 0 });
    surface.deleteForward();
    const head = surface.state().selection.head;
    expect(paragraphTextOf(surface.session.part(), head.paragraphId)).toBe('');
    expect(surface.state().lastRejection).toBeNull();
    // Typing at the caret goes into the first cell.
    surface.type('Z');
    expect(cells(surface)[0]).toEqual([['Z'], ['']]);
  });
});
