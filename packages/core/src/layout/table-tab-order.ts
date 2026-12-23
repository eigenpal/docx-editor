// Which cell Tab and Shift+Tab reach in a table, and what they select in it.
//
// The first lookup in a layout indexes the cells of every table (`cellAddressAt`). All other
// reads stay in one w:tbl (CT_Tbl, ECMA-376 Part 1 §17.4.37) and visit each of its cells about
// once, so a repeated key does not depend on the rest of the document.

import {
  cellAddressAt,
  collectParagraphs,
  placedCellsOf,
  type PlacedCell,
} from './semantic-cell-selection.ts';
import type { SemanticLayout } from './semantic-records.ts';

/**
 * The cell Tab (`next`) or Shift+Tab (`previous`) moves to from the innermost cell holding
 * `paragraphId`: the table's cells in the order where their painted content starts, each once (a
 * cell split across pages included), skipping the cells a vertical merge continues and the empty
 * stand-in a merge that crosses a page paints at the top of the next page. Its paragraphs come
 * with it, in document order, nested tables included. `end` when no cell follows in that
 * direction, null outside a table.
 *
 * Limitation: this order can differ from the order of the w:tc elements (CT_Tc, ECMA-376 Part 1
 * §17.4.65). When a row breaks across pages and the content of its first cell starts on the next
 * page, the second cell comes first.
 */
export function cellInTabOrder(
  layout: SemanticLayout,
  paragraphId: string,
  direction: 'next' | 'previous'
): { readonly cellId: string; readonly paragraphIds: readonly string[] } | 'end' | null {
  const address = cellAddressAt(layout, paragraphId);
  if (!address) return null;
  const placed = placedCellsOf(layout, address.tableId);
  const contentFrom = (at: number) => {
    const cellId = placed[at]!.cell.id;
    const paragraphIds = cellParagraphsFrom(placed, cellId, at);
    return paragraphIds.length > 0 ? { cellId, paragraphIds } : null;
  };
  const seen = new Set<string>();
  const before: number[] = [];
  let reached = false;
  for (let at = 0; at < placed.length; at += 1) {
    const { cell, isHeaderRepeat } = placed[at]!;
    // A cell takes its place where its content starts. An earlier placement holds no blocks,
    // and a cell that a w:vMerge (CT_VMerge, §17.4.84) continues never holds any.
    if (isHeaderRepeat || cell.vMergeContinue || cell.blocks.length === 0) continue;
    if (seen.has(cell.id)) continue;
    seen.add(cell.id);
    if (reached) {
      const target = contentFrom(at);
      if (target) return target;
    } else if (cell.id !== address.cellId) {
      if (direction === 'previous') before.push(at);
    } else if (direction === 'next') {
      reached = true;
    } else {
      while (before.length > 0) {
        const target = contentFrom(before.pop()!);
        if (target) return target;
      }
      return 'end';
    }
  }
  // A paragraph in a cell a vertical merge continues has no place in the order.
  return reached ? 'end' : null;
}

/** The paragraphs of one cell of `tableId`, in document order, nested tables included. */
export function paragraphsInTableCell(
  layout: SemanticLayout,
  tableId: string,
  cellId: string
): readonly string[] {
  return cellParagraphsFrom(placedCellsOf(layout, tableId), cellId, 0);
}

/**
 * One cell's paragraphs from place `from` to the end of the table: a w:tc (CT_Tc, §17.4.65)
 * can continue on later pages. A repeated header row (w:tblHeader, §17.4.49) adds nothing.
 */
function cellParagraphsFrom(
  placed: readonly PlacedCell[],
  cellId: string,
  from: number
): readonly string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (let at = from; at < placed.length; at += 1) {
    const { cell, isHeaderRepeat } = placed[at]!;
    if (isHeaderRepeat || cell.id !== cellId) continue;
    for (const block of cell.blocks) collectParagraphs(block, found, seen);
  }
  return found;
}
