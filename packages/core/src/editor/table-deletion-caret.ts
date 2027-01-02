// Table edits check the structural caret for every operation. Only the
// last one takes input, and that paragraph must also appear on the page.
import { findNode, parentNodeOf } from '../store/package/ooxml-edit.ts';
import type { OoxmlPart } from '../store/package/ooxml-tree.ts';
import { runIsDirectlyHidden } from '../store/package/run-hidden.ts';
import { paragraphOffsetIndex } from '../store/store/tree-op-segments.ts';
import { firstStoryParagraphId } from '../store/package/story-blocks.ts';
import { caretAfterBlockRemoval } from '../store/store/tree-op-blocks.ts';
import { caretCellAfterRowDeletion, rowGrid } from '../store/store/tree-op-table-vmerge.ts';
import { fragmentParagraphs } from '../layout/line-segments.ts';
import type { BlockFragmentRecord, SemanticLayout } from '../layout/semantic-records.ts';
import { placedCellsOf, rowCellAtGridColumn } from '../layout/semantic-cell-selection.ts';
import { paragraphLinesFor } from '../layout/paragraph-lines.ts';
import { columnDeletionCaret } from '../store/store/tree-op-table-column-caret.ts';
import {
  isCellPendingDeletion,
  isRowPendingDeletion,
} from '../store/store/tree-op-table-column-marks.ts';
import {
  readTableContentTopology,
  type EditableTableTopology,
} from '../store/store/tree-op-table-topology.ts';

// Even a painted paragraph can belong to a row or cell awaiting deletion
// (w:del and w:cellDel, CT_TrackChange, §§17.13.5.12 and 17.13.5.1).
// Typing at either edge can also inherit w:vanish (CT_OnOff, §17.3.2.41).
function cannotTakeTyping(part: OoxmlPart, id: string, atEnd = false) {
  const paragraph = findNode(part, id);
  if (paragraph?.kind !== 'paragraph') return true;
  for (let parent = parentNodeOf(part, id); parent; parent = parentNodeOf(part, parent.id)) {
    if (parent.kind === 'tableRow' && isRowPendingDeletion(parent)) return true;
    if (parent.kind === 'tableCell' && isCellPendingDeletion(parent)) return true;
  }
  const { segments } = paragraphOffsetIndex(paragraph);
  const edge = atEnd ? segments.at(-1) : segments[0];
  const run = edge?.runId && findNode(part, edge.runId);
  return !!run && run.kind === 'run' && runIsDirectlyHidden(run);
}

// The physical deleteBlock operation already places the caret at the
// nearest paragraph. Keep its exact offset when that edge takes typing.
// A suggestion leaves the table in place, so always name a destination.
export function caretBesideTable(
  part: OoxmlPart,
  layout: SemanticLayout,
  tableId: string,
  keepCommitted: boolean
) {
  let useCommitted = keepCommitted;
  const target = caretAfterBlockRemoval(part, tableId, (id, atEnd) => {
    const painted = paragraphLinesFor(layout, id).length > 0;
    if (painted && !cannotTakeTyping(part, id, useCommitted && atEnd)) return true;
    const tryStart = painted && useCommitted && atEnd;
    useCommitted = false;
    return tryStart && !cannotTakeTyping(part, id);
  });
  if (!target) return null;
  return useCommitted ? undefined : target.paragraphId;
}

function visibleDestination(
  part: OoxmlPart,
  layout: SemanticLayout,
  tableId: string,
  paragraphId?: string
) {
  if (paragraphId && !cannotTakeTyping(part, paragraphId)) return paragraphId;
  return caretBesideTable(part, layout, tableId, false) ?? null;
}

function placedRowIds(layout: SemanticLayout, tableId: string) {
  const placed = new Set<string>();
  for (const { row } of placedCellsOf(layout, tableId)) placed.add(row.id);
  return placed;
}

function firstParagraph(blocks: readonly BlockFragmentRecord[]): string | undefined {
  for (const block of blocks) {
    if (block.kind === 'paragraph') return fragmentParagraphs(block)[0];
    for (const row of block.rows) {
      if (row.isHeaderRepeat || row.revisionKind === 'delete') continue;
      for (const cell of row.cells) {
        const first = firstParagraph(cell.blocks);
        if (first) return first;
      }
    }
  }
  return undefined;
}

// A cell can start with a nested w:tbl (CT_Tbl, §17.4.37). Its first
// physical row can be hidden even though the outer row is visible.
function firstPaintedCellParagraph(layout: SemanticLayout, tableId: string, cellId: string) {
  for (const placed of placedCellsOf(layout, tableId)) {
    if (placed.isHeaderRepeat || placed.cell.id !== cellId) continue;
    const paragraph = firstParagraph(placed.cell.blocks);
    if (paragraph) return paragraph;
  }
  return undefined;
}

// Keep the committed caret on a normal split. Only look up a different
// paragraph when the preserved content starts with an unpainted row.
export function splitCaretOverride(
  part: OoxmlPart,
  layout: SemanticLayout,
  tableId: string,
  cellId: string
) {
  const cell = findNode(part, cellId);
  const first = cell?.kind === 'tableCell' && firstStoryParagraphId(cell);
  if (!first) return undefined;
  if (paragraphLinesFor(layout, first).length && !cannotTakeTyping(part, first)) return undefined;
  return visibleDestination(
    part,
    layout,
    tableId,
    firstPaintedCellParagraph(layout, tableId, cellId)
  );
}

/**
 * Where the caret goes after Delete rows (`w:tr`, 17.4.78): the row that takes the deleted
 * rows' place, in the grid column of the anchor cell, so the reader can keep deleting or
 * typing there. When the deleted rows end the table, use the row above them.
 */
export function caretAfterDeletedRows(
  part: OoxmlPart,
  layout: SemanticLayout,
  anchor: { readonly tableId: string; readonly gridColumnIndex: number },
  rowIds: readonly string[],
  suggesting: boolean
) {
  const topo = readTableContentTopology(part.root, anchor.tableId);
  if (!topo.ok) return null;
  const { rows } = topo.topology;
  const deleted = new Set(rowIds);
  let first = -1;
  let last = -1;
  // A row with w:trPr/w:del (CT_TrackChange, §17.13.5.12) or a
  // collapsed w:hidden marker (CT_OnOff, §17.4.20) can serve an
  // intermediate operation, but cannot take the next input.
  const placed = placedRowIds(layout, anchor.tableId);
  rows.forEach(({ row }, index) => {
    if (deleted.has(row.id)) {
      if (first === -1) first = index;
      last = index;
    } else if (!placed.has(row.id) || isRowPendingDeletion(row)) {
      deleted.add(row.id);
    }
  });
  if (first === -1) return null;
  let index = last + 1;
  while (index < rows.length && deleted.has(rows[index]!.row.id)) index++;
  if (index === rows.length) {
    index = first - 1;
    while (index >= 0 && deleted.has(rows[index]!.row.id)) index--;
  }
  const next = rows[index];
  if (!next) {
    const caretParagraphId = visibleDestination(part, layout, anchor.tableId);
    return caretParagraphId && { caretParagraphId };
  }
  const cell = rowCellAtGridColumn(layout, anchor.tableId, next.row.id, anchor.gridColumnIndex);
  const at = cell ? next.cells.findIndex((node) => node.id === cell.id) : -1;
  const target = caretCellAfterRowDeletion(rows, index, at, deleted);
  const paragraph = target && firstPaintedCellParagraph(layout, anchor.tableId, target.id);
  if (paragraph) {
    const caretParagraphId = visibleDestination(part, layout, anchor.tableId, paragraph);
    return caretParagraphId && { caretParagraphId };
  }
  // Deleting the restart can expose a w:vMerge continuation (CT_VMerge,
  // §17.4.84). In All Markup a proposed deletion can keep it covered.
  // Reserve a visible fallback until the new layout answers that question.
  if (!target || rowGrid(next.row).slots[at]?.vMergeKind !== 'continue') return null;
  // A deleted row that still exists in the source can take over the
  // merge. Only rely on promotion if the physical rows also agree.
  let fallback = visibleDestination(part, layout, anchor.tableId);
  if (!fallback && target === next.cells[at]) {
    // Proposed view removes the marked rows. Other views can still
    // show them, so use the cell only for a physical promotion there.
    const promoted =
      layout.displayMode === 'proposed' ||
      (!suggesting && caretCellAfterRowDeletion(rows, index, at, new Set(rowIds)) === target);
    const first = promoted && firstStoryParagraphId(target);
    if (first && !cannotTakeTyping(part, first)) fallback = first;
  }
  return (
    fallback && {
      caretParagraphId: fallback,
      exposedCell: { tableId: anchor.tableId, cellId: target.id },
    }
  );
}

export function exposedCellCaret(
  part: OoxmlPart,
  layout: SemanticLayout,
  { tableId, cellId }: { readonly tableId: string; readonly cellId: string }
): string | undefined {
  const paragraph = firstPaintedCellParagraph(layout, tableId, cellId);
  return paragraph && !cannotTakeTyping(part, paragraph) ? paragraph : undefined;
}

// Undefined keeps the committed caret. Null refuses the command when
// the stored paragraph and its visible alternative are both unavailable.
export function caretAfterDeletedColumns(
  part: OoxmlPart,
  layout: SemanticLayout,
  topology: EditableTableTopology,
  ids: readonly string[],
  tracking: boolean
) {
  const target = columnDeletionCaret(topology, ids, tracking);
  if (!target) return null;
  if (paragraphLinesFor(layout, target.paragraphId).length) {
    return cannotTakeTyping(part, target.paragraphId)
      ? visibleDestination(part, layout, topology.table.id)
      : undefined;
  }
  // Layout can collapse a w:hidden row (CT_OnOff, §17.4.20). Repeat
  // the same column calculation in the first row that takes input.
  const placed = placedRowIds(layout, topology.table.id);
  const first = topology.rows.find(({ row }) => placed.has(row.id) && !isRowPendingDeletion(row));
  const visible = first && columnDeletionCaret(topology, ids, tracking, first);
  const paragraph =
    visible && firstPaintedCellParagraph(layout, topology.table.id, visible.cell.id);
  return paragraph ? visibleDestination(part, layout, topology.table.id, paragraph) : null;
}
