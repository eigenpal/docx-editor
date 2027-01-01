// The grid columns each cell of a table occupies, read from the tree without a layout.
//
// The answer is the one layout gives, by the same helpers: the row's skipped columns
// (`w:gridBefore`, CT_DecimalNumber, ECMA-376 Part 1 §17.4.15), then the span of each cell
// (`w:gridSpan`, CT_DecimalNumber, §17.4.17), less the leading columns that no row reaches.

import type { OoxmlElement } from '@docx-editor.dev/core/store';
import { tableContentChildren } from '../store/package/content-control-nodes.ts';
import { healedTableView } from '../store/store/tree-op-table-heal.ts';
import { wmlChildNamed } from '../store/store/tree-op-table-shared.ts';
import { leadingUnreachedColumns } from './table-reached-grid.ts';
import {
  placeRowCells,
  planTableRow,
  withTableRowReuseFor,
  type TableRowPlan,
} from './table-structure-rows.ts';

/** Where one cell sits on its table's grid. */
export interface TableCellGridPlace {
  /** First grid column of the cell, counted from 0 in stored cell order. */
  readonly gridColumn: number;
  /** How many grid columns the cell covers, at least 1. */
  readonly gridSpan: number;
}

interface KnownPlaces {
  readonly table: OoxmlElement;
  readonly places: ReadonlyMap<string, TableCellGridPlace>;
}
// The tree is immutable, so one pass answers for every cell until an edit replaces the table's
// node. Kept under the table's stable properties, so undo history holds one answer per table.
const known = new WeakMap<OoxmlElement, KnownPlaces>();

/**
 * The grid place of every cell of `table` by cell id, with all tracked rows and cells in place.
 * Cells of nested tables are not included.
 */
export function tableCellGridPlaces(table: OoxmlElement): ReadonlyMap<string, TableCellGridPlace> {
  const owner = wmlChildNamed(table, 'tblPr') ?? table;
  const last = known.get(owner);
  if (last?.table === table) return last.places;
  const places = readPlaces(table);
  known.set(owner, { table, places });
  return places;
}

function readPlaces(table: OoxmlElement): ReadonlyMap<string, TableCellGridPlace> {
  const rows = tableContentChildren(healedTableView(table).children);
  const placed: Pick<TableRowPlan, 'cells' | 'starts' | 'spans'>[] = [];
  let cellEnd = 0;
  let hasOmittedRows = false;
  withTableRowReuseFor(rows.length, () => {
    for (const row of rows) {
      if (row.kind !== 'tableRow') continue;
      const plan = planTableRow(row, 'all-markup', undefined);
      // A hidden row has no place in the layout, but its cells keep their stated columns.
      if (!plan) hasOmittedRows = true;
      const cells = plan ?? placeRowCells(row);
      cellEnd = Math.max(cellEnd, cells.cellEnd);
      placed.push(cells);
    }
  });
  const lead = leadingUnreachedColumns(placed, cellEnd, hasOmittedRows);
  const out = new Map<string, TableCellGridPlace>();
  for (const { cells, starts, spans } of placed) {
    let index = 0;
    for (const cell of cells) {
      if (cell.kind !== 'tableCell') continue;
      out.set(cell.id, { gridColumn: starts[index]! - lead, gridSpan: spans[index]! });
      index += 1;
    }
  }
  return out;
}
