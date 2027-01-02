// A table bookmark keeps its XML markers at the row edges. Only the cells
// between its two inclusive grid columns belong to the bookmark.
import { parentNodeOf } from './ooxml-edit.ts';
import type { OoxmlElement, OoxmlParagraphNode, OoxmlPart } from './ooxml-tree.ts';
import { storyParagraphs } from './story-blocks.ts';
import { tableAncestorOf, wmlAttributeValue } from '../store/tree-op-table-shared.ts';
import {
  readTableSelectionGrid,
  visualCellOf,
  type MergeableTable,
} from '../store/tree-op-table-cell-shape.ts';
import { validRangeGrid } from '../store/table-range-grid.ts';
import { paragraphOffsetIndex } from '../store/tree-op-segments.ts';
import type { BookmarkPosition, BookmarkRecord } from './bookmark-list.ts';

export interface BookmarkColumns {
  readonly first: number;
  readonly last: number;
}

export interface BookmarkCells {
  readonly tableId: string;
  readonly cellIds: readonly string[];
  readonly paragraphIds: readonly string[];
  readonly start: BookmarkPosition;
  readonly end: BookmarkPosition;
}

// w:bookmarkStart (CT_Bookmark, inherited CT_BookmarkRange, ECMA-376
// Part 1, 17.13.6.2). Both bounds are ST_DecimalNumber (§17.18.10).
export function bookmarkColumns(marker: OoxmlElement): BookmarkColumns | undefined {
  const column = (name: string) => {
    const raw = wmlAttributeValue(marker, name)?.trim();
    return raw && /^[+-]?\d+$/.test(raw) ? Number(raw) : NaN;
  };
  const first = column('colFirst');
  const last = column('colLast');
  return first >= 0 && first <= last ? Object.freeze({ first, last }) : undefined;
}

export function containingCell(part: OoxmlPart, id: string, table: MergeableTable) {
  let parent = parentNodeOf(part, id);
  while (parent && parent.id !== table.topology.table.id) {
    if (parent.kind === 'tableCell') {
      const entry = table.index.byId.get(parent.id);
      if (entry) return entry;
    }
    parent = parentNodeOf(part, parent.id);
  }
  return undefined;
}

export interface ColumnRange extends BookmarkColumns {
  readonly table: MergeableTable;
  readonly firstRow: number;
  readonly lastRow: number;
}

// Ignore limits outside one w:tbl (CT_Tbl, §17.4.37). A block-level
// w:bookmarkEnd (CT_MarkupRange, §17.13.6.1) can follow the last cell, so
// look up the rows through the resolved paragraphs. Null means the grid
// cannot safely represent this bookmark. Undefined means a normal range.
export interface ColumnGrids {
  readonly purpose: 'bookmark' | 'permission';
  readonly tables: Map<string, MergeableTable | null>;
}

export function columnRange(
  part: OoxmlPart,
  pair: Pick<BookmarkRecord, 'startNodeId' | 'endNodeId' | 'start' | 'end'>,
  limits: BookmarkColumns,
  grids: ColumnGrids
): ColumnRange | null | undefined {
  const owner = tableAncestorOf(part, pair.startNodeId);
  if (!owner || tableAncestorOf(part, pair.endNodeId)?.id !== owner.id) return undefined;
  let table = grids.tables.get(owner.id);
  if (table === undefined) {
    const read = readTableSelectionGrid(part, owner.id);
    table = read.ok && validRangeGrid(owner, read.table, grids.purpose) ? read.table : null;
    grids.tables.set(owner.id, table);
  }
  if (!table) return null;
  const start = containingCell(part, pair.start.paragraphId, table);
  const end = containingCell(part, pair.end.paragraphId, table);
  if (!start || !end || start.rowIndex > end.rowIndex) return null;
  // A missing w:tblGrid (CT_TblGrid, §17.4.48) takes its width from the cells.
  if (
    limits.last >= table.topology.gridColumns.length &&
    !table.index.placed.some((cell) => cell.endCol >= limits.last)
  )
    return undefined;
  return { ...limits, table, firstRow: start.rowIndex, lastRow: end.rowIndex };
}

/** A membership query needs only the cell at the caret, even for a long bookmark. */
export function columnContains(part: OoxmlPart, range: ColumnRange, paragraphId: string): boolean {
  const cell = containingCell(part, paragraphId, range.table);
  if (!cell || cell.startCol < range.first || cell.endCol > range.last) return false;
  // Match navigation for both the owner and continuation of a w:vMerge
  // (CT_VMerge, §17.4.84) that crosses a row boundary of the bookmark.
  const visual = visualCellOf(range.table, cell);
  return visual.rowFrom >= range.firstRow && visual.rowTo <= range.lastRow;
}

/** Resolve the cell contents only for a range the caller actually opens. */
export function bookmarkCells(range: ColumnRange): BookmarkCells | null {
  const { table, firstRow, lastRow, first, last } = range;
  const cellIds: string[] = [];
  const paragraphIds: string[] = [];
  let tail: OoxmlParagraphNode | undefined;
  // w:tr (CT_Row, §17.4.78) and w:tc (CT_Tc, §17.4.65). Reuse grid
  // positions including w:gridBefore and w:gridSpan (CT_DecimalNumber,
  // §§17.4.15, 17.4.17). Never widen a bookmark across a partial merge
  // (w:vMerge, CT_VMerge, §17.4.84), even if a pointer drag would do so.
  // Row ordinals come from the bounded table index, never a document attribute.
  for (let row = firstRow; row <= lastRow; row++) {
    const cells = table.index.byRow.get(row);
    if (!cells) return null;
    let next = first;
    for (const cell of cells) {
      if (cell.endCol < first || cell.startCol > last) continue;
      const visual = visualCellOf(table, cell);
      if (
        cell.startCol !== next ||
        cell.endCol > last ||
        visual.rowFrom < firstRow ||
        visual.rowTo > lastRow
      )
        return null;
      next = cell.endCol + 1;
      cellIds.push(cell.cell.id);
      const paragraphs = storyParagraphs(cell.cell);
      if (!paragraphs.length) return null;
      for (const paragraph of paragraphs) {
        if (paragraph.kind !== 'paragraph') return null;
        paragraphIds.push(paragraph.id);
        tail = paragraph;
      }
    }
    if (next !== last + 1) return null;
  }
  if (!tail) return null;
  const end = { paragraphId: tail.id, offset: paragraphOffsetIndex(tail).length };
  return {
    tableId: table.topology.table.id,
    cellIds,
    paragraphIds,
    start: { paragraphId: paragraphIds[0]!, offset: 0 },
    end,
  };
}
