// The grid columns that rejecting an insertion takes back.
//
// Rejecting `w:cellIns` (ECMA-376 Part 1 §17.13.5.2) removes cells. When it removes every cell of
// a grid column, the column goes with them: its `w:gridCol` (§17.4.16) leaves the `w:tblGrid` and
// the other cells keep the width and span they have, as they were before the insertion. A cell
// that goes alone still leaves its space to a neighbour, because the column stays for the other
// rows. So does an accepted deletion (`rebuildRevisionTable`), which keeps the table's width.

import { WML_NAMESPACE_URI, type OoxmlElement } from '../package/ooxml-tree.ts';
import { tableChildren } from './revision-table-children.ts';
import { recordedProperties } from './tree-op-tracked-properties.ts';
import { wmlAttributeValue, wmlChildNamed } from './tree-op-table-shared.ts';

export interface DroppedColumns {
  /** The removed cells whose space goes with their columns, so no neighbour takes it. */
  readonly cells: ReadonlySet<string>;
  /** The `w:gridCol` ids that leave the live grid. */
  readonly gridColumns: ReadonlySet<string>;
  /** Where a boundary of the original grid is once the columns are gone. */
  boundaryAfter(boundary: number): number;
}

/** The cells of one surviving row on the original grid. */
interface PlacedRow {
  readonly cells: readonly {
    readonly id: string;
    readonly from: number;
    readonly to: number;
  }[];
  readonly before: number;
  /** Where the last cell ends. */
  readonly end: number;
  readonly after: number;
}

function count(container: OoxmlElement | undefined, name: string, fallback: number): number {
  const node = container && wmlChildNamed(container, name);
  const value = Number(node && wmlAttributeValue(node, 'val'));
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

const spanOf = (cell: OoxmlElement): number => count(wmlChildNamed(cell, 'tcPr'), 'gridSpan', 1);

function placed(row: OoxmlElement): PlacedRow {
  const properties = wmlChildNamed(row, 'trPr');
  const before = count(properties, 'gridBefore', 0);
  let at = before;
  const cells = tableChildren(row, 'tableCell').map((cell) => {
    const from = at;
    at += spanOf(cell);
    return { id: cell.id, from, to: at };
  });
  return { cells, before, end: at, after: count(properties, 'gridAfter', 0) };
}

function gridColumnsOf(grid: OoxmlElement): OoxmlElement[] {
  const columns: OoxmlElement[] = [];
  for (const child of grid.children)
    if (
      child.kind !== 'textValue' &&
      child.namespaceUri === WML_NAMESPACE_URI &&
      child.localName === 'gridCol'
    )
      columns.push(child);
  return columns;
}

/** Whether a pending property change of a surviving cell records another span. */
function recordsAnotherSpan(row: OoxmlElement): boolean {
  return tableChildren(row, 'tableCell').some((cell) => {
    const properties = wmlChildNamed(cell, 'tcPr');
    const change = properties && wmlChildNamed(properties, 'tcPrChange');
    const recorded = change && recordedProperties(change);
    if (!recorded) return false;
    return (
      count({ ...properties, children: recorded } as OoxmlElement, 'gridSpan', 1) !== spanOf(cell)
    );
  });
}

/**
 * The columns `removed` empties, by their index in the original grid: every surviving row that
 * reaches the column covers it with a removed cell, and a removed cell goes with all its columns
 * or with none.
 */
function emptiedColumns(
  rows: readonly PlacedRow[],
  removed: ReadonlySet<string>,
  columns: number
): ReadonlySet<number> {
  // Counts over columns, kept as a change at each boundary: a span is a number from the file, so
  // no walk follows one.
  const counter = () => {
    const changes = new Array<number>(columns + 1).fill(0);
    return {
      add(from: number, to: number): void {
        const end = Math.min(to, columns);
        if (from >= end) return;
        changes[from]! += 1;
        changes[end]! -= 1;
      },
      totals(): number[] {
        let total = 0;
        return changes.map((change) => (total += change));
      },
    };
  };
  const covered = counter();
  const held = counter();
  const joined = counter();
  for (const row of rows) {
    held.add(0, row.before);
    held.add(row.end, row.end + row.after);
    for (const cell of row.cells) {
      if (!removed.has(cell.id) || cell.to > columns) held.add(cell.from, cell.to);
      else {
        covered.add(cell.from, cell.to);
        // A removed cell ties each of its columns to the next one.
        joined.add(cell.from, cell.to - 1);
      }
    }
  }
  const [coveredAt, heldAt, joinedAt] = [covered.totals(), held.totals(), joined.totals()];
  const emptied = new Set<number>();
  for (let start = 0, end: number; start < columns; start = end) {
    let whole = coveredAt[start]! > 0;
    for (end = start; end < columns;) {
      whole &&= heldAt[end]! === 0;
      if (joinedAt[end++]! === 0) break;
    }
    if (whole) for (let column = start; column < end; column += 1) emptied.add(column);
  }
  return emptied;
}

function dropping(
  cells: readonly string[],
  gridColumns: readonly string[],
  emptied: ReadonlySet<number>,
  columns: number
): DroppedColumns {
  const boundaries = [0];
  for (let column = 0; column < columns; column += 1)
    boundaries.push(boundaries[column]! + (emptied.has(column) ? 0 : 1));
  return {
    cells: new Set(cells),
    gridColumns: new Set(gridColumns),
    boundaryAfter: (boundary) =>
      boundary <= columns ? boundaries[boundary]! : boundary - emptied.size,
  };
}

/**
 * What of the removed cells' space leaves the table with their columns, or null when neighbours
 * take all of it. `rebuilt` is the table after the rejection restored any recorded properties and
 * before any neighbour takes space.
 */
export function droppedRevisionColumns(
  original: OoxmlElement,
  rebuilt: OoxmlElement,
  removed: ReadonlySet<string>
): DroppedColumns | null {
  const grid = wmlChildNamed(original, 'tblGrid');
  const liveGrid = wmlChildNamed(rebuilt, 'tblGrid');
  if (!grid || !liveGrid) return null;
  const columns = gridColumnsOf(grid);
  const liveColumns = gridColumnsOf(liveGrid);
  const survivors = new Map(tableChildren(rebuilt, 'tableRow').map((row) => [row.id, row]));
  const pairs = tableChildren(original, 'tableRow').flatMap((row) => {
    const after = survivors.get(row.id);
    return after ? [{ row: placed(row), after }] : [];
  });
  const removedCells = pairs.flatMap(({ row }) =>
    row.cells.filter((cell) => removed.has(cell.id)).map((cell) => cell.id)
  );
  if (removedCells.length === 0) return null;
  const emptied = emptiedColumns(
    pairs.map(({ row }) => row),
    removed,
    columns.length
  );

  // A rejected `w:tblGridChange` (§17.13.5.33) restored the grid from before the cells came. When
  // the rows already fill it, no space is left to give away.
  const restored =
    liveColumns.length !== columns.length ||
    liveColumns.some((column, index) => column.id !== columns[index]!.id);
  if (restored) {
    const fills = pairs.every(({ row, after }) => {
      const now = placed(after);
      const size = now.end + now.after;
      return row.end + row.after === columns.length
        ? size === liveColumns.length
        : size <= liveColumns.length;
    });
    return fills ? dropping(removedCells, [], emptied, columns.length) : null;
  }

  // Restored or still pending spans describe another grid than the live one.
  const sameSpans = pairs.every(({ row, after }) => {
    const now = placed(after);
    const kept = row.cells.filter((cell) => !removed.has(cell.id));
    return (
      now.before === row.before &&
      now.after === row.after &&
      now.cells.length === kept.length &&
      now.cells.every((cell, index) => {
        const was = kept[index]!;
        return cell.id === was.id && cell.to - cell.from === was.to - was.from;
      }) &&
      !recordsAnotherSpan(after)
    );
  });
  if (!sameSpans || emptied.size === 0 || emptied.size === columns.length) return null;
  // A pending grid change has to describe the grid without the columns, or restoring it later
  // would bring back columns that no row fills.
  const change = wmlChildNamed(liveGrid, 'tblGridChange');
  const recordedGrid = change && wmlChildNamed(change, 'tblGrid');
  if (
    change &&
    (!recordedGrid || gridColumnsOf(recordedGrid).length !== columns.length - emptied.size)
  )
    return null;
  return dropping(
    pairs.flatMap(({ row }) =>
      row.cells
        .filter((cell) => removed.has(cell.id) && emptied.has(cell.from))
        .map((cell) => cell.id)
    ),
    [...emptied].map((index) => columns[index]!.id),
    emptied,
    columns.length
  );
}

/** `table` without the grid columns the decision emptied. */
export function withoutGridColumns(
  table: OoxmlElement,
  gridColumns: ReadonlySet<string>
): OoxmlElement {
  if (gridColumns.size === 0) return table;
  return {
    ...table,
    children: table.children.map((child) =>
      child.kind !== 'textValue' &&
      child.namespaceUri === WML_NAMESPACE_URI &&
      child.localName === 'tblGrid'
        ? ({
            ...child,
            children: child.children.filter((column) => !gridColumns.has(column.id)),
          } as OoxmlElement)
        : child
    ),
  } as OoxmlElement;
}
