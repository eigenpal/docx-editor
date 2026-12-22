// Which cell Tab reaches, and how much of the document it reads to find it.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { cellAddressAt, paragraphsInCells, placedCellsOf } from '../semantic-cell-selection.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { SemanticLayout, TableFragmentRecord } from '../semantic-records.ts';
import { cellInTabOrder, paragraphsInTableCell } from '../table-tab-order.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const measurer = createFixedMeasurer(6, 14);

function lay(body: string): SemanticLayout {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return layoutSemanticDocument(result.part, 1, { measurer });
}

const p = (text: string, pPr = '') => `<w:p>${pPr}<w:r><w:t>${text}</w:t></w:r></w:p>`;
const tc = (content: string, tcPr = '') => `<w:tc><w:tcPr>${tcPr}</w:tcPr>${content}</w:tc>`;
const tr = (cells: string, trPr = '') => `<w:tr><w:trPr>${trPr}</w:trPr>${cells}</w:tr>`;
const table = (rows: string) =>
  '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
  `${rows}</w:tbl>`;
const SHORT_PAGE =
  '<w:sectPr><w:pgSz w:w="6000" w:h="2400"/><w:pgMar w:top="400" w:bottom="400" ' +
  'w:left="600" w:right="600" w:header="0" w:footer="0"/></w:sectPr>';

const tablesOf = (layout: SemanticLayout): TableFragmentRecord[] =>
  layout.pages
    .flatMap((page) => page.fragments)
    .filter((block): block is TableFragmentRecord => block.kind === 'table');
const tableIds = (layout: SemanticLayout) => [...new Set(tablesOf(layout).map((t) => t.tableId))];

/** The text of the paragraphs of a cell, read from the layout. */
const textOf = (layout: SemanticLayout, ids: readonly string[]) => {
  const lines = new Map<string, string>();
  const visit = (blocks: TableFragmentRecord['rows'][number]['cells'][number]['blocks']) => {
    for (const block of blocks)
      if (block.kind === 'table')
        for (const row of block.rows) for (const cell of row.cells) visit(cell.blocks);
      else if (!lines.has(block.paragraphId))
        lines.set(block.paragraphId, block.lines[0]!.spans.map((span) => span.text).join(''));
  };
  for (const page of layout.pages) visit(page.fragments);
  return ids.map((id) => lines.get(id));
};

/** The first paragraph of each cell that Tab passes from `start`, up to the last cell. */
function walk(layout: SemanticLayout, start: string, direction: 'next' | 'previous'): string[] {
  const passed = [start];
  for (let presses = 0; presses < 100; presses += 1) {
    const reached = cellInTabOrder(layout, passed.at(-1)!, direction);
    if (reached === 'end') return passed;
    if (!reached) throw new Error('the walk left the table');
    // The full read of the document is the reference for the scoped one.
    expect(reached.paragraphIds).toEqual(paragraphsInCells(layout, [reached.cellId]));
    passed.push(reached.paragraphIds[0]!);
  }
  throw new Error('the walk does not end');
}

/**
 * Count the reads of each table's placed cells while `run` runs. The first Tab in a layout also
 * builds the index of cell addresses, which reads every table. That index is ready here.
 */
function placedReads(layout: SemanticLayout, run: () => void): Map<string, number> {
  cellAddressAt(layout, '');
  const reads = new Map<string, number>();
  const restore: (() => void)[] = [];
  for (const id of tableIds(layout)) {
    const placed = placedCellsOf(layout, id) as unknown[];
    placed.forEach((value, at) => {
      const get = () => {
        reads.set(id, (reads.get(id) ?? 0) + 1);
        return value;
      };
      Object.defineProperty(placed, at, { get, configurable: true, enumerable: true });
      restore.push(() =>
        Object.defineProperty(placed, at, { value, writable: true, configurable: true })
      );
    });
  }
  try {
    run();
  } finally {
    for (const undo of restore) undo();
  }
  return reads;
}

const grid = (rows: number) =>
  table(Array.from({ length: rows }, (_, i) => tr(tc(p(`a${i}`)) + tc(p(`b${i}`)))).join(''));

describe('the cells Tab reads', () => {
  for (const count of [4, 64]) {
    test(`stay in the table of the caret, with ${count} tables`, () => {
      const layout = lay(Array.from({ length: count }, () => grid(2) + p('gap')).join(''));
      const ids = tableIds(layout);
      expect(ids).toHaveLength(count);
      const own = ids[count / 2]!;
      const cells = placedCellsOf(layout, own).map((entry) => entry.cell.id);
      const [from] = paragraphsInCells(layout, [cells[1]!]);
      const reads = placedReads(layout, () => {
        expect(cellInTabOrder(layout, from!, 'next')).toMatchObject({ cellId: cells[2] });
        expect(cellInTabOrder(layout, from!, 'previous')).toMatchObject({ cellId: cells[0] });
        expect(paragraphsInTableCell(layout, own, cells[1]!)).toEqual([from!]);
      });
      expect([...reads.keys()]).toEqual([own]);
    });
  }

  for (const rows of [4, 128]) {
    test(`are read about once each, in a table of ${rows} rows`, () => {
      const layout = lay(grid(rows));
      const [id] = tableIds(layout);
      const cells = placedCellsOf(layout, id!).map((entry) => entry.cell.id);
      expect(cells).toHaveLength(rows * 2);
      for (const at of [1, rows, rows * 2 - 2]) {
        const [from] = paragraphsInCells(layout, [cells[at]!]);
        for (const [direction, to] of [
          ['next', at + 1],
          ['previous', at - 1],
        ] as const) {
          const reads = placedReads(layout, () =>
            expect(cellInTabOrder(layout, from!, direction)).toMatchObject({ cellId: cells[to] })
          );
          expect(reads.get(id!)).toBeLessThanOrEqual(cells.length + 3);
        }
      }
    });
  }
});

describe('the order of the cells', () => {
  test('follows a header row, a cell split across pages, and a cell that starts later', () => {
    // On page one the last row has room for the first line of `long`, and no room for the tall
    // line of `tall`. So `tall` starts on the next page, below the repeated header row.
    const long = Array.from({ length: 9 }, (_, i) => p(`long${i}`)).join('');
    const tall = '<w:p><w:r><w:rPr><w:sz w:val="80"/></w:rPr><w:t>tall</w:t></w:r></w:p>';
    const layout = lay(
      table(
        tr(tc(p('h1')) + tc(p('h2')), '<w:tblHeader/>') +
          tr(tc(p('a')) + tc(p('b'))) +
          tr(tc(p('c')) + tc(p('d'))) +
          tr(tc(long) + tc(tall)) +
          tr(tc(p('y')) + tc(p('z')))
      ) +
        p('end') +
        SHORT_PAGE
    );
    const [id] = tableIds(layout);
    const placed = placedCellsOf(layout, id!);
    expect(placed.some((entry) => entry.isHeaderRepeat)).toBe(true);
    expect(placed.filter((entry) => entry.rowIndex === 3)[1]!.cell.blocks).toEqual([]);
    const [first] = paragraphsInCells(layout, [placed[0]!.cell.id]);
    const forward = walk(layout, first!, 'next');
    expect(textOf(layout, forward)).toEqual([
      'h1',
      'h2',
      'a',
      'b',
      'c',
      'd',
      'long0',
      'tall',
      'y',
      'z',
    ]);
    expect(walk(layout, forward.at(-1)!, 'previous')).toEqual([...forward].reverse());
    // All paragraphs of the split cell come with it, from each page that shows it.
    const split = cellInTabOrder(layout, forward[5]!, 'next');
    if (split === null || split === 'end') throw new Error('no split cell');
    const pages = placed.filter((entry) => entry.cell.id === split.cellId);
    expect(new Set(pages.map((entry) => entry.pageIndex)).size).toBeGreaterThan(1);
    expect(textOf(layout, split.paragraphIds)).toEqual(
      Array.from({ length: 9 }, (_, i) => `long${i}`)
    );
  });

  test('skips merged cells, and keeps a nested table with the cell that holds it', () => {
    const layout = lay(
      p('before') +
        grid(1) +
        table(
          tr(tc(p('a'), '<w:vMerge w:val="restart"/>') + tc(grid(1) + p('after'))) +
            tr(tc(p(''), '<w:vMerge/>') + tc(p('b')))
        )
    );
    const outer = tableIds(layout)[1]!;
    const cells = placedCellsOf(layout, outer).map((entry) => entry.cell.id);
    const [first] = paragraphsInCells(layout, [cells[0]!]);
    const holder = cellInTabOrder(layout, first!, 'next');
    if (holder === null || holder === 'end') throw new Error('no cell with a nested table');
    expect(textOf(layout, holder.paragraphIds)).toEqual(['a0', 'b0', 'after']);
    // From the nested table, Tab stays in the nested table.
    const [a0, b0, after] = holder.paragraphIds;
    expect(cellInTabOrder(layout, a0!, 'next')).toMatchObject({ paragraphIds: [b0] });
    expect(cellInTabOrder(layout, b0!, 'next')).toBe('end');
    expect(cellInTabOrder(layout, a0!, 'previous')).toBe('end');
    const last = cellInTabOrder(layout, after!, 'next');
    expect(last).toMatchObject({ cellId: cells[3] });
    expect(cellInTabOrder(layout, after!, 'previous')).toMatchObject({ cellId: cells[0] });
  });

  test('has no answer outside a table', () => {
    const layout = lay(p('text') + grid(1));
    const outside = layout.pages[0]!.fragments[0]!;
    if (outside.kind !== 'paragraph') throw new Error('no body paragraph');
    expect(cellInTabOrder(layout, outside.paragraphId, 'next')).toBeNull();
    expect(paragraphsInTableCell(layout, 'no such table', 'no such cell')).toEqual([]);
  });
});
