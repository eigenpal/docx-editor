// Table region selection (cell, row, column, whole table) and the whole-table Backspace
// deletion. Selecting plans no ops, so it is allowed while viewing.

import type { EditorCommand } from '@docx-editor.dev/core/contracts/editor';
import {
  cellAddressAt,
  cellSelectionBetween,
  coversWholeTable,
  tableBandCellSelection,
  tableContextAt,
  wholeTableCellSelection,
  type CellSelection,
} from '../layout/semantic-cell-selection.ts';
import type { SemanticLayout } from '../layout/semantic-records.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import { partOfNodeId } from './surface-scope.ts';
import { suggestingAuthorOf } from './table-cell-structure-plan.ts';
import type { TableCommandPlan, TableCommandPlannerInput } from './table-command-plan.ts';
import { planTableBackspace } from './table-delete-plan.ts';

type SelectTableRegion = Extract<EditorCommand, { type: 'selectTableRegion' }>;

export function planSelectTableRegion(
  input: TableCommandPlannerInput,
  command: SelectTableRegion
): TableCommandPlan {
  const tableId =
    input.cellSelection?.tableId ??
    tableContextAt(input.layout, input.selection.head.paragraphId)?.tableId;
  const outside = {
    ok: false,
    code: 'unsupported',
    reason: 'the selection is not inside a table',
  } as const;
  if (tableId === undefined) return outside;
  if (command.region === 'table') {
    const cells = wholeTableCellSelection(input.layout, tableId);
    return cells ? { ok: true, ops: [], selection: { kind: 'selectCells', cells } } : outside;
  }
  const current = input.cellSelection ?? cellsOfRange(input, tableId);
  if (!current) return outside;
  const region: string = command.region;
  if (region !== 'cell' && region !== 'row' && region !== 'column')
    return { ok: false, code: 'invalidArgs', reason: `unknown table region ${region}` };
  const cells =
    region === 'cell'
      ? withoutRowEnds(current)
      : tableBandCellSelection(input.layout, tableId, current, region);
  return cells ? { ok: true, ops: [], selection: { kind: 'selectCells', cells } } : outside;
}

/** The same cells, selected as cells, without their row ends. */
function withoutRowEnds(cells: CellSelection): CellSelection {
  if (!cells.selectedAsRows) return cells;
  const { selectedAsRows: _rowEnds, ...rest } = cells;
  return rest;
}

/**
 * The cells that a text range touches in the table of its head: the rectangle between the
 * cells of its two ends. An anchor outside that table counts as the head's cell.
 */
function cellsOfRange(input: TableCommandPlannerInput, tableId: string): CellSelection | null {
  const head = cellAddressAt(input.layout, input.selection.head.paragraphId);
  if (!head || head.tableId !== tableId) return null;
  const anchor = cellAddressAt(input.layout, input.selection.anchor.paragraphId);
  return cellSelectionBetween(input.layout, anchor?.tableId === tableId ? anchor : head, head);
}

/**
 * Backspace on a whole-table selection deletes the table; Delete only empties its cells.
 * Suggesting marks its rows deleted, or strikes the cell text when a row cannot be marked.
 */
export function wholeTableDeletionPlan(
  layout: SemanticLayout,
  cellSelection: CellSelection | null,
  surface: Pick<PaginatedSurface, 'author' | 'editingMode' | 'session'>
): TableCommandPlan | null {
  if (!cellSelection || !coversWholeTable(layout, cellSelection)) return null;
  const { suggestingAuthor } = suggestingAuthorOf(surface);
  if (surface.editingMode() === 'suggest' && !suggestingAuthor) return null;
  const { tableId } = cellSelection;
  const part = partOfNodeId(surface.session, tableId) ?? surface.session.part();
  return planTableBackspace(part, layout, tableId, suggestingAuthor);
}
