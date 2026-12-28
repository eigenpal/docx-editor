// Which pending mark on a cell speaks for its column, and which only repeats its row's.
//
// `w:cellIns` and `w:cellDel` (ECMA-376 Part 1 §17.13.5.2, §17.13.5.1) mark one cell each, and a
// tracked column marks one cell of every row. The `w:ins` or `w:del` in the `w:trPr` of a tracked
// row (§17.13.5.17, §17.13.5.12) decides that row alone, but some files mark its cells too. Where
// a pending row crosses a pending column, the cell holds the column's mark.

import {
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlTableCellNode,
  type OoxmlTableRowNode,
} from '../package/ooxml-tree.ts';
import type { WmlFreshNamespaceContext } from '../package/wml-namespace.ts';
import { MAX_TABLE_COLUMNS } from './table-constraints.ts';
import type { EditableTableTopology } from './tree-op-table-topology.ts';
import { cloneWithNewIds } from './tree-op-nodes.ts';
import { patchTcPrChild, removeTcPrChild } from './tree-op-table-properties.ts';
import { wmlAttributeValue, wmlChildNamed } from './tree-op-table-shared.ts';
import { freshWmlElement } from './tree-op-tables.ts';

type Rows = EditableTableTopology['rows'];

const ROW_MARK_OF_CELL_MARK: Readonly<Record<string, string>> = { cellIns: 'ins', cellDel: 'del' };

const NONE: readonly OoxmlElement[] = [];

function marksIn(container: OoxmlElement | undefined, ...names: string[]): readonly OoxmlElement[] {
  let marks = NONE;
  for (const child of container?.children ?? []) {
    if (
      child.kind !== 'textValue' &&
      child.namespaceUri === WML_NAMESPACE_URI &&
      names.includes(child.localName)
    )
      marks = [...marks, child];
  }
  return marks;
}

/**
 * The pending insertion and deletion marks of a cell. Collaborators who suggest one deletion at
 * once leave a mark each, so a cell can hold more than one.
 */
export const cellMarksOf = (cell: OoxmlTableCellNode): readonly OoxmlElement[] =>
  marksIn(wmlChildNamed(cell, 'tcPr'), 'cellIns', 'cellDel');

export const hasCellMark = (cell: OoxmlTableCellNode): boolean => cellMarksOf(cell).length > 0;

/** Whether a cell of `row` holds a mark that does not repeat the row's own. */
export const hasOwnCellMark = (row: OoxmlTableRowNode, cell: OoxmlTableCellNode): boolean =>
  cellMarksOf(cell).some((mark) => rowMarksRepeatedBy(row, mark).length === 0);

/** Whether a deletion of the row is pending. */
export const isRowPendingDeletion = (row: OoxmlTableRowNode): boolean =>
  marksIn(wmlChildNamed(row, 'trPr'), 'del').length > 0;

/** Whether accepting the pending deletions of a cell removes it. */
export const isCellPendingDeletion = (cell: OoxmlTableCellNode): boolean =>
  cellMarksOf(cell).some((mark) => mark.localName === 'cellDel');

/** The marks of `row` that `mark`, on one of its cells, can repeat. */
function rowMarksRepeatedBy(row: OoxmlTableRowNode, mark: OoxmlElement): readonly OoxmlElement[] {
  const author = wmlAttributeValue(mark, 'author');
  return marksIn(wmlChildNamed(row, 'trPr'), ROW_MARK_OF_CELL_MARK[mark.localName]!).filter(
    (own) => wmlAttributeValue(own, 'author') === author
  );
}

function positive(container: OoxmlElement | undefined, name: string, fallback: number): number {
  const node = container && wmlChildNamed(container, name);
  const value = Number(node && wmlAttributeValue(node, 'val'));
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/** The cell of each row over grid column `column`; a row that does not reach it has none. */
export function cellsOverColumn(
  rows: Rows,
  column: number
): readonly (OoxmlTableCellNode | undefined)[] {
  return rows.map(({ row, cells }) => {
    let at = positive(wmlChildNamed(row, 'trPr'), 'gridBefore', 0);
    if (at > column) return undefined;
    for (const cell of cells) {
      at += positive(wmlChildNamed(cell, 'tcPr'), 'gridSpan', 1);
      if (at > column) return cell;
    }
    return undefined;
  });
}

/**
 * The marks that `cells`, one per row, hold for themselves rather than for their row.
 *
 * A saved file can number the marks of one row or column apart, so a mark that could repeat its
 * row's is read as the column's only where another row agrees: a row that is not pending holds
 * the same kind of mark, or another row holds the same one.
 */
export function marksBesideRow(
  rows: Rows,
  cells: readonly (OoxmlTableCellNode | undefined)[]
): readonly (readonly OoxmlElement[])[] {
  const kindOf = (mark: OoxmlElement) =>
    `${mark.localName}\0${wmlAttributeValue(mark, 'author') ?? ''}`;
  const idOf = (mark: OoxmlElement) => `${kindOf(mark)}\0${wmlAttributeValue(mark, 'id') ?? ''}`;
  const settled = new Set<string>();
  const shared = new Map<string, number>();
  const read = cells.map((cell, index) => {
    if (!cell) return [];
    return cellMarksOf(cell).flatMap((mark) => {
      const repeated = rowMarksRepeatedBy(rows[index]!.row, mark);
      if (repeated.length === 0) settled.add(kindOf(mark));
      const id = wmlAttributeValue(mark, 'id');
      if (repeated.some((own) => wmlAttributeValue(own, 'id') === id)) return [];
      shared.set(idOf(mark), (shared.get(idOf(mark)) ?? 0) + 1);
      return [{ mark, repeats: repeated.length > 0 }];
    });
  });
  return read.map((entries) =>
    entries
      .filter(
        ({ mark, repeats }) => !repeats || settled.has(kindOf(mark)) || shared.get(idOf(mark))! > 1
      )
      .map(({ mark }) => mark)
  );
}

interface PlacedCell {
  readonly cell: OoxmlTableCellNode;
  readonly start: number;
  readonly end: number;
  readonly marked: boolean;
}

/** One answer per immutable row, so an edit to one row reads only that row again. */
const placedRows = new WeakMap<Rows[number], readonly PlacedCell[]>();

function placedCells(entry: Rows[number]): readonly PlacedCell[] {
  const known = placedRows.get(entry);
  if (known) return known;
  let end = positive(wmlChildNamed(entry.row, 'trPr'), 'gridBefore', 0);
  const placed = entry.cells.map((cell) => {
    const start = end;
    end += positive(wmlChildNamed(cell, 'tcPr'), 'gridSpan', 1);
    return { cell, start, end, marked: hasCellMark(cell) };
  });
  placedRows.set(entry, placed);
  return placed;
}

/** The marks of each marked cell, by cell id. */
type CellMarks = ReadonlyMap<string, readonly OoxmlElement[]>;
const NO_MARKS: CellMarks = new Map();
const marksOfTable = new WeakMap<Rows, CellMarks>();

/** Walks each row once, whatever the number of pending columns. */
function readPendingColumnMarks(rows: Rows): CellMarks {
  const placed = rows.map(placedCells);
  const marked = new Set<number>();
  for (const cells of placed) {
    // `w:gridBefore` and `w:gridSpan` come from the file; no grid reaches past the limit.
    for (const cell of cells) {
      if (cell.marked && cell.start < MAX_TABLE_COLUMNS) marked.add(cell.start);
    }
  }
  const columns = [...marked].sort((left, right) => left - right);
  const covering = columns.map(() => rows.map((): PlacedCell | undefined => undefined));
  placed.forEach((cells, rowIndex) => {
    let next = 0;
    columns.forEach((column, index) => {
      while (next < cells.length && cells[next]!.end <= column) next += 1;
      const entry = cells[next];
      if (entry && entry.start <= column) covering[index]![rowIndex] = entry;
    });
  });
  const pending = new Map<string, readonly OoxmlElement[]>();
  covering.forEach((over, index) => {
    const marks = marksBesideRow(
      rows,
      over.map((entry) => entry?.cell)
    );
    const kind = marks.find((own) => own.length > 0)?.[0]!.localName;
    const ofKind = marks.map((own) => own.filter((mark) => mark.localName === kind));
    if (!ofKind.every((own, at) => !over[at] || own.length > 0)) return;
    // A wider cell that only passes over this column is read at the column it starts in.
    over.forEach((entry, at) => {
      if (entry?.start === columns[index]) pending.set(entry.cell.id, ofKind[at]!);
    });
  });
  return pending;
}

/**
 * The marks of the pending columns that `rows[rowIndex]` crosses, by cell id. A column is
 * pending when every row that reaches it holds the same kind of mark there. A cell marked on
 * its own, as shifting cells leaves one, is not a column.
 */
export function pendingColumnMarks(rows: Rows, rowIndex: number): CellMarks {
  const { cells } = rows[rowIndex]!;
  if (!cells.some(hasCellMark)) return NO_MARKS;
  let known = marksOfTable.get(rows);
  if (!known) marksOfTable.set(rows, (known = readPendingColumnMarks(rows)));
  const own = new Map<string, readonly OoxmlElement[]>();
  for (const { id } of cells) {
    const marks = known.get(id);
    if (marks) own.set(id, marks);
  }
  return own;
}

/** `cell` with `mark` as its one pending insertion or deletion mark. */
export function cellWithMark(
  cell: OoxmlTableCellNode,
  mark: OoxmlElement,
  nextId: () => string,
  wml: WmlFreshNamespaceContext
): OoxmlTableCellNode {
  const own = wmlChildNamed(cell, 'tcPr');
  return cellWithProperties(cell, markedCellProperties(own, mark, nextId, wml));
}

/**
 * A new cell of a pending column, with copies of the `marks` its other cells hold. The column
 * stays one suggestion for each mark, and deciding one of them leaves the others here too.
 */
export function cellJoiningColumn(
  cell: OoxmlTableCellNode,
  marks: readonly OoxmlElement[] | undefined,
  nextId: () => string,
  wml: WmlFreshNamespaceContext
): OoxmlTableCellNode {
  if (!marks?.length) return cell;
  const [first, ...rest] = marks.map((mark) => cloneWithNewIds(mark, nextId) as OoxmlElement);
  const marked = cellWithMark(cell, first!, nextId, wml);
  if (rest.length === 0) return marked;
  const own = wmlChildNamed(marked, 'tcPr')!;
  return cellWithProperties(marked, {
    ...own,
    children: own.children.flatMap((child) =>
      child.id === first!.id ? [child, ...rest] : [child]
    ),
  } as OoxmlElement);
}

function cellWithProperties(
  cell: OoxmlTableCellNode,
  properties: OoxmlElement
): OoxmlTableCellNode {
  const own = wmlChildNamed(cell, 'tcPr');
  const children: OoxmlNode[] = own
    ? cell.children.map((child) => (child === own ? properties : child))
    : [properties, ...cell.children];
  return Object.freeze({ ...cell, children }) as OoxmlTableCellNode;
}

/**
 * A cell's `w:tcPr` with `mark` as its one pending insertion or deletion mark: a cell takes one
 * of `w:cellIns`, `w:cellDel` and `w:cellMerge` (`EG_CellMarkupElements`).
 */
export function markedCellProperties(
  own: OoxmlElement | undefined,
  mark: OoxmlElement,
  nextId: () => string,
  wml: WmlFreshNamespaceContext
): OoxmlElement {
  let properties = own ?? freshWmlElement('tcPr', nextId, wml, []);
  for (const name of Object.keys(ROW_MARK_OF_CELL_MARK)) {
    if (name === mark.localName) continue;
    const removed = removeTcPrChild(properties, name);
    if (removed.ok) properties = removed.container;
  }
  const patched = patchTcPrChild(properties, mark);
  return patched.ok ? patched.container : properties;
}
