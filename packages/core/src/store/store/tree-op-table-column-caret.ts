import type { OoxmlTableCellNode } from '../package/ooxml-tree.ts';
import { firstStoryParagraphId } from '../package/story-blocks.ts';
import { isCellPendingDeletion, isRowPendingDeletion } from './tree-op-table-column-marks.ts';
import type { EditableTableTopology } from './tree-op-table-topology.ts';
import { rowGrid } from './tree-op-table-vmerge.ts';

function cellCaret(cell: OoxmlTableCellNode | undefined) {
  const paragraphId = cell && firstStoryParagraphId(cell);
  return cell && paragraphId ? { cell, paragraphId } : undefined;
}

// A rectangle is deleted from left to right. The cell on the right can
// receive input until its turn. The cell on the left must have survived
// earlier operations. Validate each actual destination in one row pass.
export function columnDeletionCaret(
  topology: EditableTableTopology,
  ids: readonly string[],
  tracking: boolean,
  // A row with w:trPr/w:del (CT_TrackChange, §17.13.5.12) still
  // participates in the edit but cannot receive the next keystroke.
  first = topology.rows.find(({ row, cells }) => cells.length && !isRowPendingDeletion(row))
) {
  const { gridColumns } = topology;
  if (!first) return undefined;
  const { slots } = rowGrid(first.row);
  const selected = new Set(ids);
  let caret: ReturnType<typeof cellCaret>;
  let uncovered = selected.size;
  let previous: OoxmlTableCellNode | undefined;
  let surviving: OoxmlTableCellNode | undefined;
  for (const [at, cell] of first.cells.entries()) {
    // A proposed column deletion (w:cellDel, CT_TrackChange, §17.13.5.1)
    // can remain beside a column whose insertion the author withdraws.
    if (tracking && isCellPendingDeletion(cell)) continue;
    const slot = slots[at];
    if (!slot) return undefined;
    const end = Math.min(slot.startCol + slot.span, gridColumns.length);
    let count = 0;
    for (let col = slot.startCol; col < end; col++) {
      if (selected.has(gridColumns[col]!.id)) count++;
    }
    uncovered -= count;
    // A w:gridSpan (CT_DecimalNumber, §17.4.17) keeps its own caret
    // while it shrinks. Only the final operation removes the cell.
    if (count && slot.span > 1) {
      caret = cellCaret(cell);
      if (!caret) return undefined;
    }
    if (count && count === slot.span) {
      let right = at + 1;
      while (tracking && right < first.cells.length && isCellPendingDeletion(first.cells[right]!))
        right++;
      const landing = first.cells[right] ?? previous;
      caret = cellCaret(landing);
      if (!caret) return undefined;
    } else {
      surviving ??= cell;
      previous = cell;
    }
    if (uncovered === 0) return caret;
  }
  // The merged-column planner keeps the first surviving cell of a short row.
  return cellCaret(surviving);
}
