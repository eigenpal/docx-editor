// A compound table border lays out as a single rule as wide as its painted band.
//
// `w:tblBorders` (CT_TblBorders, ECMA-376 §17.4.38), a row's `w:tblPrEx` borders (§17.4.39)
// and `w:tcBorders` (CT_TcBorders, §17.4.66) hold CT_Border sides (§17.3.4). The standard
// names the `double` and `triple` line styles (ST_Border, §17.18.2) and leaves their
// geometry open. The engine paints a `double` side as two strokes and a gap, each `w:sz`
// wide, and a `triple` side as three strokes and two gaps. The rows and the cell content
// give up that whole band, exactly as they do for a `single` side of the same width.

import { expect, test } from 'bun:test';
import { applyTreeOp } from '../../store/store/tree-ops.ts';
import { createLayoutSession } from '../layout-session.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { caretAt } from '../semantic-interaction.ts';
import type { SemanticLayout } from '../semantic-records.ts';
import { lay, load, measurer } from './table-row-keep-fixtures.ts';

const SIDES = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'] as const;
const sides = (names: readonly string[], val: string, sz: number) =>
  names.map((name) => `<w:${name} w:val="${val}" w:sz="${sz}" w:color="000000"/>`).join('');
const para = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;

/**
 * A 3x2 table. `table` are its `w:tblBorders` sides, `middle` the borders of cell r1c1, and
 * `exception` the `w:tblPrEx` borders of the middle row.
 */
function grid(table: string, middle = '', spacing = '', exception = ''): string {
  const cell = (row: number, column: number) =>
    `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${
      row === 1 && column === 1 && middle ? `<w:tcBorders>${middle}</w:tcBorders>` : ''
    }</w:tcPr>${para(`r${row}c${column}`)}</w:tc>`;
  const rowProperties = (row: number) =>
    row === 1 && exception
      ? `<w:tblPrEx><w:tblBorders>${exception}</w:tblBorders></w:tblPrEx>`
      : '';
  const rows = [0, 1, 2]
    .map((row) => `<w:tr>${rowProperties(row)}${cell(row, 0)}${cell(row, 1)}</w:tr>`)
    .join('');
  return (
    `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/>${spacing}` +
    `<w:tblBorders>${table}</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr>` +
    `<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>${rows}</w:tbl>`
  );
}

/** Every box the borders can move: the table, its rows, its cells and their text. */
function boxes(layout: SemanticLayout): unknown {
  return layout.pages.map((page) =>
    page.fragments.map((fragment) =>
      fragment.kind === 'table'
        ? {
            box: fragment.box,
            rows: fragment.rows.map((row) => ({
              box: row.box,
              cells: row.cells.map((cell) => ({
                box: cell.box,
                text: cell.blocks.map((block) => block.box),
              })),
            })),
          }
        : fragment.box
    )
  );
}

const layoutOf = (table: string, mode: number) =>
  lay(load(para('Before') + table + para('After')), mode);

// The band of each style for `w:sz="8"` (1pt), as the `w:sz` of the single rule that is as
// wide.
const BANDS = [
  ['double', 24],
  ['triple', 40],
] as const;

for (const mode of [12, 14, 15]) {
  test.each(BANDS)(
    `in compatibility mode ${mode} a table of %s rules lays out as one of single rules as wide`,
    (line, twinSz) => {
      const compound = layoutOf(grid(sides(SIDES, line, 8)), mode);
      const twin = layoutOf(grid(sides(SIDES, 'single', twinSz)), mode);
      expect(boxes(compound)).toEqual(boxes(twin));
    }
  );

  test.each(BANDS)(
    `in compatibility mode ${mode} a cell with %s rules lays out as one with single rules as wide`,
    (line, twinSz) => {
      const own = ['top', 'left', 'bottom', 'right'];
      const thin = sides(SIDES, 'single', 4);
      const compound = layoutOf(grid(thin, sides(own, line, 8)), mode);
      const twin = layoutOf(grid(thin, sides(own, 'single', twinSz)), mode);
      expect(boxes(compound)).toEqual(boxes(twin));
    }
  );

  test.each(BANDS)(
    `in compatibility mode ${mode} a row exception of %s rules lays out as one of single rules as wide`,
    (line, twinSz) => {
      const thin = sides(SIDES, 'single', 4);
      const compound = layoutOf(grid(thin, '', '', sides(SIDES, line, 8)), mode);
      const twin = layoutOf(grid(thin, '', '', sides(SIDES, 'single', twinSz)), mode);
      expect(boxes(compound)).toEqual(boxes(twin));
      expect(boxes(compound)).not.toEqual(boxes(layoutOf(grid(thin), mode)));
    }
  );
}

test.each(BANDS)(
  'with cell spacing a table of %s rules lays out as one of single rules as wide',
  (line, twinSz) => {
    const spacing = '<w:tblCellSpacing w:w="60" w:type="dxa"/>';
    const compound = layoutOf(grid(sides(SIDES, line, 8), '', spacing), 15);
    const twin = layoutOf(grid(sides(SIDES, 'single', twinSz), '', spacing), 15);
    expect(boxes(compound)).toEqual(boxes(twin));
  }
);

test('a double rule takes more room than a single rule of the same w:sz', () => {
  const single = layoutOf(grid(sides(SIDES, 'single', 8)), 15);
  const double = layoutOf(grid(sides(SIDES, 'double', 8)), 15);
  const tableOf = (layout: SemanticLayout) =>
    layout.pages[0]!.fragments.find((fragment) => fragment.kind === 'table')!;
  // The top rule, the two rules between the rows and the bottom rule each take 3pt and no
  // longer 1pt.
  expect(tableOf(double).box.height - tableOf(single).box.height).toBeCloseTo(4 * 2, 6);
});

test('a table with `none` or `nil` rules lays out as a table without rules', () => {
  const none = layoutOf(grid(sides(SIDES, 'none', 0)), 15);
  const nil = layoutOf(grid(sides(SIDES, 'nil', 0)), 15);
  const bare = layoutOf(grid(''), 15);
  expect(boxes(none)).toEqual(boxes(bare));
  expect(boxes(nil)).toEqual(boxes(bare));
});

test('typing beside a double rule keeps the incremental layout equal to a fresh one', () => {
  let part = load(para('Before') + grid(sides(SIDES, 'double', 8)) + para('After'));
  const session = createLayoutSession();
  const cache = createParagraphLayoutCache();
  const first = lay(part, 15, { session, cache });
  const table = first.pages[0]!.fragments.find((fragment) => fragment.kind === 'table')!;
  const paragraphId = (table.rows[1]!.cells[1]!.blocks[0] as { paragraphId: string }).paragraphId;
  for (let offset = 0; offset < 8; offset++) {
    const edit = applyTreeOp(part, { op: 'insertText', paragraphId, offset, text: 'wide ' });
    if (!edit.ok) throw new Error(edit.reason);
    part = edit.part;
    const incremental = lay(part, 15, { session, cache });
    expect(JSON.stringify(incremental.pages)).toBe(JSON.stringify(lay(part).pages));
  }
});

test.each(BANDS)(
  'the caret in a cell with %s rules stands where the single rule puts it',
  (line, twinSz) => {
    const caretIn = (table: string) => {
      const layout = layoutOf(table, 15);
      const fragment = layout.pages[0]!.fragments.find((entry) => entry.kind === 'table')!;
      const cell = fragment.rows[1]!.cells[1]!;
      const paragraphId = (cell.blocks[0] as { paragraphId: string }).paragraphId;
      const at = (offset: number) => caretAt(layout, { paragraphId, offset }, measurer);
      return { cell: cell.box, start: at(0), end: at(4) };
    };
    const compound = caretIn(grid(sides(SIDES, line, 8)));
    const twin = caretIn(grid(sides(SIDES, 'single', twinSz)));
    expect(compound.start).not.toBeNull();
    expect(compound).toEqual(twin);
    // The caret stays inside the cell, to the right of the band on its left side.
    expect(compound.start!.x).toBeGreaterThan(compound.cell.x);
    expect(compound.end!.x).toBeGreaterThan(compound.start!.x);
  }
);
