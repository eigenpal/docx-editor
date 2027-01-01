// Planning row and column moves: `moveRow`, `moveColumn`, and a row drag's drop.
//
// The store moves a contiguous run of rows (`w:tr`, ECMA-376 Part 1, 17.4.78) or grid
// columns (`w:gridCol`, 17.4.16, with the `w:tc` of 17.4.65 over them) and refuses anything
// that cuts a merge. A step always passes one neighbouring group: a row, or the rows a
// vertical merge (`w:vMerge`, 17.4.84) joins; a column, or the columns a spanning cell
// (`w:gridSpan`, 17.4.17) joins. Columns widen a selection to whole spanning groups. Rows
// do not: a row selection that takes only part of a vertical merge is refused, and the
// rows move only when the selection holds every row of the merge.

import type { OoxmlElement, OoxmlPart } from '../store/package/ooxml-tree.ts';
import { wmlChildNamed } from '../store/store/tree-op-table-shared.ts';
import {
  openColumnBoundaries,
  openRowBoundaries,
  trackingOf,
} from '../store/store/tree-op-move-table-rows.ts';
import { rowsOutJoin } from '../store/store/tree-op-move-table-rows-out.ts';
import {
  type EditableTableTopology,
  readEditableTableTopology,
  readTableContentTopology,
} from '../store/store/tree-op-table-topology.ts';
import { mapTopologyRejection } from '../store/store/tree-op-tables.ts';
import { buildRowGridSlots } from '../store/store/tree-op-table-vmerge.ts';
import { applyTreeOp, validateTreeOp, type TreeDocOp } from '../store/store/tree-ops.ts';
import type { TreeOpRejection } from '../store/store/tree-op-types.ts';
import type { EditorCommand } from '../contracts/editor.ts';
import { WRAPPED_TABLE_REASON } from './table-command-refusal.ts';
import type { ChromeSlotId } from './chrome-controls.ts';
import { cellAddressAt, cellSelectionBetween } from '../layout/semantic-cell-selection.ts';
import type { SemanticLayout } from '../layout/semantic-records.ts';
import type { SemanticSelection } from '../layout/semantic-interaction.ts';

/** The chrome slots that run a row or column move, for the toolbar command table. */
export const TABLE_MOVE_SLOT_COMMANDS: Partial<Record<ChromeSlotId, EditorCommand>> = {
  'table.moveRowUp': { type: 'moveRow', direction: 'up' },
  'table.moveRowDown': { type: 'moveRow', direction: 'down' },
  'table.moveColumnLeft': { type: 'moveColumn', direction: 'left' },
  'table.moveColumnRight': { type: 'moveColumn', direction: 'right' },
};

export const MOVE_ROW_AT_TOP = 'nothing is above the table for the rows to move past';
export const MOVE_ROW_AT_BOTTOM = 'nothing is below the table for the rows to move past';
/**
 * Header rows (`w:tblHeader`, `CT_OnOff`, 17.4.49) repeat only as a run that starts at the
 * first row of the table, so a body row cannot pass them.
 */
export const MOVE_BODY_ROWS_ABOVE_HEADER = 'body rows cannot move above the header rows';
/** Header rows move only among the header rows at the top of their table. */
export const MOVE_HEADER_ROWS_BELOW_BODY =
  'header rows stay at the top of the table; turn off Repeat as header row to move them';
/** A vertical merge crosses the line below the next table's header rows, where rows land. */
export const MOVE_ROWS_INTO_HEADER_MERGE =
  'a merged cell crosses the header rows of the next table, so rows cannot land below them';
/** A suggested move whose rows the next step could not move again below the header rows. */
export const SUGGESTING_MOVE_BELOW_HEADER_REFUSAL =
  'suggesting cannot move these rows below the header rows of the next table; stop suggesting to move them';
export const MOVE_COLUMN_AT_LEFT = 'the columns are already at the left edge of the table';
export const MOVE_COLUMN_AT_RIGHT = 'the columns are already at the right edge of the table';
/**
 * A spanning cell (`w:gridSpan`, `CT_DecimalNumber`, 17.4.17) widens the moved columns to the table edge in the
 * move direction, so nothing is left for them to pass. Without this reason the refusal would
 * say the columns are at the edge when the selected ones are not.
 */
export const MOVE_COLUMNS_MERGED_TO_EDGE =
  'a merged cell joins these columns to the table edge, so they cannot move this way';
export const MOVE_ROWS_SPLIT_MERGE =
  'these rows share merged cells with rows outside the selection; select all the merged rows to move them';
export const MOVE_ROWS_WRAPPED =
  'a row inside a content control or custom XML prevents moving rows in this table';
export const MOVE_COLUMNS_IRREGULAR =
  'this table has rows that do not fill its column grid, so its columns cannot move';
export const MOVE_COLUMN_INTO_MERGE = 'a column cannot be dropped inside merged cells';
export const SUGGESTING_COLUMN_MOVE_REFUSAL =
  'suggesting cannot move a table column; stop suggesting to move it';
export const SUGGESTING_ROW_MOVE_REFUSAL =
  'suggesting cannot move rows that hold bookmarks, comments, notes, fields, pictures, content controls, nested tables, or tracked changes; stop suggesting to move them';

export type MovePlan =
  | { readonly ok: true; readonly ops: readonly TreeDocOp[] }
  | { readonly ok: false; readonly code: 'unsupported' | 'invalidArgs'; readonly reason: string };

export interface MoveAnchor {
  readonly tableId: string;
  readonly cellIds: readonly string[];
}

/**
 * The cells a move takes from a text range whose ends sit in two cells of one table: the
 * rectangle those cells define, as a cell selection over them would. Undo can leave such a
 * range over cells that were a cell selection, and the move still takes every row (or column)
 * the range covers. Otherwise `cellIds` stays as it is.
 */
export function moveCellsOfRange(
  layout: SemanticLayout,
  selection: SemanticSelection,
  tableId: string,
  cellIds: readonly string[]
): readonly string[] {
  const anchor = cellAddressAt(layout, selection.anchor.paragraphId);
  const head = cellAddressAt(layout, selection.head.paragraphId);
  if (!anchor || !head || anchor.tableId !== tableId || head.tableId !== tableId) return cellIds;
  if (anchor.cellId === head.cellId) return cellIds;
  return cellSelectionBetween(layout, anchor, head)?.cellIds ?? cellIds;
}

export interface MovePlanInput {
  readonly part: OoxmlPart;
  /** The suggesting author, whose tracked form the plan checks before it is offered. */
  readonly suggestingAuthor?: string;
  /** Whether left and right are swapped because the table lays out right to left. */
  readonly visualRtl: boolean;
  /**
   * The rows of a table that repeat as header rows (`w:tblHeader`, 17.4.49), as layout
   * resolves them from the row, its table style, and merges. Without it, row moves do not
   * guard header rows.
   */
  readonly headerRowIds?: (tableId: string) => ReadonlySet<string> | null;
}

/**
 * How many rows at the top of the table repeat as header rows. Header rows repeat only as a
 * run that starts at the first row (17.4.49), so a marked row after a body row does not count.
 */
function leadingHeaderRows(input: MovePlanInput, tableId: string, ids: readonly string[]): number {
  const header = input.headerRowIds?.(tableId);
  if (!header || header.size === 0) return 0;
  let count = 0;
  while (count < ids.length && header.has(ids[count]!)) count += 1;
  return count;
}

/**
 * The refusal when rows `[start, end)` would land at row boundary `boundary` (`null` for
 * leaving the table) across the line between header rows and body rows; `null` when the
 * move keeps that line. A table of header rows only, or with none, has no line to keep.
 */
function headerLineRefusal(
  headers: number,
  count: number,
  start: number,
  end: number,
  boundary: number | null
): MovePlan | null {
  if (headers === 0 || headers === count) return null;
  if (start < headers && end > headers) return refused('unsupported', MOVE_HEADER_ROWS_BELOW_BODY);
  if (end <= headers) {
    return boundary === null || boundary > headers
      ? refused('unsupported', MOVE_HEADER_ROWS_BELOW_BODY)
      : null;
  }
  return boundary !== null && boundary < headers
    ? refused('unsupported', MOVE_BODY_ROWS_ABOVE_HEADER)
    : null;
}

const refused = (code: 'unsupported' | 'invalidArgs', reason: string): MovePlan => ({
  ok: false,
  code,
  reason,
});

function storeRefusal(rejection: TreeOpRejection, axis: 'row' | 'column'): MovePlan {
  switch (rejection) {
    case 'row-hides-cell':
      return refused('unsupported', axis === 'row' ? MOVE_ROWS_WRAPPED : MOVE_COLUMNS_IRREGULAR);
    case 'unsupported-revision':
      return refused('unsupported', SUGGESTING_ROW_MOVE_REFUSAL);
    case 'table-has-merge':
      return refused(
        'unsupported',
        'this table uses a legacy horizontal merge the editor cannot change'
      );
    case 'unknown-table':
    case 'unknown-row':
    case 'unknown-grid-column':
      return refused('invalidArgs', 'the table target is no longer valid');
    default:
      return refused('unsupported', `the table operation was refused (${rejection})`);
  }
}

/** Validate untracked, and again with the suggesting author's revision when one is set. */
function validated(input: MovePlanInput, op: TreeDocOp, axis: 'row' | 'column'): MovePlan {
  const plain = validateTreeOp(input.part, op);
  if (plain) return storeRefusal(plain, axis);
  if (input.suggestingAuthor && (op.op === 'moveTableRows' || op.op === 'moveTableRowsOut')) {
    const tracked = validateTreeOp(input.part, {
      ...op,
      revision: { author: input.suggestingAuthor },
    });
    if (tracked) return storeRefusal(tracked, axis);
  }
  return { ok: true, ops: [op] };
}

/** The open boundary at or before `index`, and the first open one after it. */
function lastOpenAtOrBefore(open: readonly boolean[], index: number): number {
  let at = index;
  while (at > 0 && !open[at]) at -= 1;
  return at;
}
function firstOpenAfter(open: readonly boolean[], index: number): number {
  let at = index + 1;
  while (at < open.length - 1 && !open[at]) at += 1;
  return at;
}

/**
 * The run of rows a selection moves, widened to whole merge groups, as `[start, end)`
 * row indexes; `null` when the table cannot be read. `widened` is true when the run holds
 * rows outside the selection, because a vertical merge joins them to it.
 */
export function rowMoveRun(
  part: OoxmlPart,
  tableId: string,
  rowIds: readonly string[]
): {
  readonly ids: readonly string[];
  readonly open: readonly boolean[];
  start: number;
  end: number;
  readonly widened: boolean;
} | null {
  const topology = readEditableTableTopology(part.root, tableId);
  if (!topology.ok) return null;
  const ids = topology.topology.rows.map((entry) => entry.row.id);
  const indexes = rowIds.map((id) => ids.indexOf(id)).filter((index) => index >= 0);
  if (indexes.length === 0) return null;
  const open = openRowBoundaries(topology.topology);
  const first = Math.min(...indexes);
  const last = Math.max(...indexes);
  const start = lastOpenAtOrBefore(open, first);
  const end = firstOpenAfter(open, last);
  return { ids, open, start, end, widened: start !== first || end !== last + 1 };
}

/** Rows the selection covers: every row holding a selected cell. */
function selectedRowIds(topology: EditableTableTopology, anchor: MoveAnchor): readonly string[] {
  const selected = new Set(anchor.cellIds);
  return topology.rows
    .filter((entry) => entry.cells.some((cell) => selected.has(cell.id)))
    .map((entry) => entry.row.id);
}

export function planMoveRow(
  input: MovePlanInput,
  anchor: MoveAnchor,
  direction: 'up' | 'down',
  explicitRowId?: string
): MovePlan {
  const read = readTableContentTopology(input.part.root, anchor.tableId);
  if (!read.ok) return storeRefusal(mapTopologyRejection(read.reason), 'row');
  if (read.wrapped === 'rows') return refused('unsupported', MOVE_ROWS_WRAPPED);
  const rowIds = explicitRowId ? [explicitRowId] : selectedRowIds(read.topology, anchor);
  const run = rowMoveRun(input.part, anchor.tableId, rowIds);
  if (!run) return refused('invalidArgs', 'the table target is no longer valid');
  if (run.widened) return refused('unsupported', MOVE_ROWS_SPLIT_MERGE);
  const { ids, open, start, end } = run;
  const moved = ids.slice(start, end);
  const headers = leadingHeaderRows(input, anchor.tableId, ids);
  if (direction === 'up') {
    // Body rows right below the header rows leave the table upward past them: the reverse
    // of a row that moved down into the table and landed below its header rows.
    if (headers > 0 && headers < ids.length && start === headers) {
      return planRowsOutPastHeader(input, anchor.tableId, ids, moved, headers);
    }
    const before = start === 0 ? null : lastOpenAtOrBefore(open, start - 1);
    const line = headerLineRefusal(headers, ids.length, start, end, before);
    if (line) return line;
    if (before === null) return planRowsOut(input, anchor.tableId, moved, 'up');
    return validated(
      input,
      { op: 'moveTableRows', tableId: anchor.tableId, rowIds: moved, beforeRowId: ids[before]! },
      'row'
    );
  }
  const after = end === ids.length ? null : firstOpenAfter(open, end);
  const line = headerLineRefusal(headers, ids.length, start, end, after);
  if (line) return line;
  if (after === null) return planRowsOut(input, anchor.tableId, moved, 'down');
  return validated(
    input,
    {
      op: 'moveTableRows',
      tableId: anchor.tableId,
      rowIds: moved,
      beforeRowId: after === ids.length ? null : ids[after]!,
    },
    'row'
  );
}

/**
 * Body rows directly below the header rows move up out of the table, past the header rows
 * and the block above it, as two steps in one edit: to the top of the table, then out of
 * it. The header rows (17.4.49) stay a run from the first row once the edit is done. Where
 * nothing passable is above the table, the rows stay below the header rows.
 */
function planRowsOutPastHeader(
  input: MovePlanInput,
  tableId: string,
  ids: readonly string[],
  rowIds: readonly string[],
  headers: number
): MovePlan {
  const toTop: TreeDocOp = { op: 'moveTableRows', tableId, rowIds, beforeRowId: ids[0]! };
  const out: TreeDocOp = { op: 'moveTableRowsOut', tableId, rowIds, direction: 'up' };
  // The rows-out checks on the table and the block above it, asked with the rows that are
  // at the top now: the header rows.
  const above = validateTreeOp(input.part, {
    op: 'moveTableRowsOut',
    tableId,
    rowIds: ids.slice(0, headers),
    direction: 'up',
  });
  if (above === 'no-block-beside-table') {
    return refused('unsupported', MOVE_BODY_ROWS_ABOVE_HEADER);
  }
  const first = validated(input, toTop, 'row');
  if (!first.ok) return first;
  // The second step needs what the header rows pass above (checked), and an open line
  // between the rows and the header rows below them once they are on top.
  const topology = readEditableTableTopology(input.part.root, tableId);
  if (!topology.ok) return refused('invalidArgs', 'the table target is no longer valid');
  if (above) return storeRefusal(above, 'row');
  if (continuesMerge(topology.topology.rows[0]?.row)) {
    return refused('unsupported', MOVE_BODY_ROWS_ABOVE_HEADER);
  }
  // Suggested, the first step proposes the rows at the top and leaves a moved-from copy;
  // the second step then moves that pending proposal. Rows without pending changes take that
  // form (`copy`), which the checks above cover. Other forms are rarer, so the second step
  // is checked against the part the first step leaves.
  if (input.suggestingAuthor) {
    const revision = { author: input.suggestingAuthor };
    const moving = topology.topology.rows
      .filter((entry) => rowIds.includes(entry.row.id))
      .map((entry) => entry.row);
    if (trackingOf(moving, revision) !== 'copy') {
      const applied = applyTreeOp(input.part, { ...toTop, revision } as TreeDocOp);
      if (!applied.ok) return storeRefusal(applied.reason, 'row');
      const rejection = validateTreeOp(applied.part, { ...out, revision } as TreeDocOp);
      if (rejection) return storeRefusal(rejection, 'row');
    }
  }
  return { ok: true, ops: [toTop, out] };
}

/** Whether a cell of `row` continues a vertical merge (`w:vMerge` without `restart`). */
function continuesMerge(row: OoxmlElement | undefined): boolean {
  if (!row) return false;
  return row.children.some((cell) => {
    if (cell.kind === 'textValue' || cell.localName !== 'tc') return false;
    const tcPr = wmlChildNamed(cell, 'tcPr');
    const merge = tcPr && wmlChildNamed(tcPr, 'vMerge');
    if (!merge) return false;
    const value = merge.attributes.find((attribute) => attribute.localName === 'val')?.value;
    return value !== 'restart';
  });
}

/** The row ids of a table, in order. */
function tableRowIds(part: OoxmlPart, tableId: string): readonly string[] {
  const topology = readEditableTableTopology(part.root, tableId);
  return topology.ok ? topology.topology.rows.map((entry) => entry.row.id) : [];
}

/**
 * Rows at the table's edge leave it: they pass the next paragraph or content control and
 * land as a new table on its far side, or join the table there. Nothing passable on that
 * side refuses with the reason for that edge.
 */
function planRowsOut(
  input: MovePlanInput,
  tableId: string,
  rowIds: readonly string[],
  direction: 'up' | 'down'
): MovePlan {
  const op = { op: 'moveTableRowsOut', tableId, rowIds, direction } as const;
  if (validateTreeOp(input.part, op) === 'no-block-beside-table') {
    return refused('invalidArgs', direction === 'up' ? MOVE_ROW_AT_TOP : MOVE_ROW_AT_BOTTOM);
  }
  // Rows that join a table land at its near edge: before its first row when they move down,
  // after its last row when they move up. Header rows (17.4.49) of that table stay a run from
  // its first row, so body rows moving down continue below them, and header rows moving up
  // do not land after its body rows.
  const join = rowsOutJoin(
    input.part,
    input.suggestingAuthor ? { ...op, revision: { author: input.suggestingAuthor } } : op
  );
  if (join === null) return validated(input, op, 'row');
  const joinId = join.tableId;
  const joinIds = tableRowIds(input.part, joinId);
  const joinHeaders = leadingHeaderRows(input, joinId, joinIds);
  // A marked row after a body row does not repeat (17.4.49), so only the leading run counts.
  const sourceIds = tableRowIds(input.part, tableId);
  const sourceHeaders = new Set(sourceIds.slice(0, leadingHeaderRows(input, tableId, sourceIds)));
  const movesHeaders = rowIds.some((id) => sourceHeaders.has(id));
  if (direction === 'up') {
    return movesHeaders && joinHeaders < joinIds.length
      ? refused('unsupported', MOVE_HEADER_ROWS_BELOW_BODY)
      : validated(input, op, 'row');
  }
  if (movesHeaders || joinHeaders === 0) return validated(input, op, 'row');
  const joined = validated(input, op, 'row');
  if (!joined.ok) return joined;
  // The second step moves the arrived rows again, below the header rows. Check what the store
  // checks for it here, without applying the first step; the edit commits both or neither.

  // A vertical merge (17.4.84) must not cross the line the rows land at, nor join the rows
  // to a merge the first row of that table continues.
  const topology = readEditableTableTopology(input.part.root, joinId);
  if (
    !topology.ok ||
    !openRowBoundaries(topology.topology)[joinHeaders] ||
    continuesMerge(topology.topology.rows[0]?.row)
  ) {
    return refused('unsupported', MOVE_ROWS_INTO_HEADER_MERGE);
  }
  const ops: readonly TreeDocOp[] = [
    op,
    { op: 'moveTableRows', tableId: joinId, rowIds, beforeRowId: joinIds[joinHeaders] ?? null },
  ];
  // Suggested rows without pending changes (`copy`) and the author's own or another author's
  // inserted rows arrive as rows the second step moves again; the checks above cover them.
  // A content lock (`locked`) or a pending move's destination (`arrived`) leaves rows whose
  // second step depends on what the first one writes, so check it on that result.
  if (input.suggestingAuthor && (join.tracking === 'locked' || join.tracking === 'arrived')) {
    const revision = { author: input.suggestingAuthor };
    const applied = applyTreeOp(input.part, { ...op, revision } as TreeDocOp);
    const rejection = applied.ok
      ? validateTreeOp(applied.part, { ...ops[1]!, revision } as TreeDocOp)
      : applied.reason;
    if (rejection) return refused('unsupported', SUGGESTING_MOVE_BELOW_HEADER_REFUSAL);
  }
  return { ok: true, ops };
}

/**
 * A row drag's drop: the dragged row lands at row boundary `boundary` (`rows.length` is
 * the end). `null` when the drop leaves the row where it is. A row that shares merged
 * cells with other rows is refused, as the keyboard move refuses it.
 */
export function planRowDrop(
  input: MovePlanInput,
  tableId: string,
  rowId: string,
  boundary: number
): MovePlan | null {
  const read = readTableContentTopology(input.part.root, tableId);
  if (!read.ok) return storeRefusal(mapTopologyRejection(read.reason), 'row');
  if (read.wrapped === 'rows') return refused('unsupported', MOVE_ROWS_WRAPPED);
  const run = rowMoveRun(input.part, tableId, [rowId]);
  if (!run) return refused('invalidArgs', 'the table target is no longer valid');
  const { ids, open, start, end } = run;
  if (boundary >= start && boundary <= end) return null;
  if (run.widened) return refused('unsupported', MOVE_ROWS_SPLIT_MERGE);
  if (!open[boundary]) return refused('unsupported', 'a row cannot be dropped inside merged cells');
  const line = headerLineRefusal(
    leadingHeaderRows(input, tableId, ids),
    ids.length,
    start,
    end,
    boundary
  );
  if (line) return line;
  return validated(
    input,
    {
      op: 'moveTableRows',
      tableId,
      rowIds: ids.slice(start, end),
      beforeRowId: boundary >= ids.length ? null : ids[boundary]!,
    },
    'row'
  );
}

/** Grid columns the selection covers, as indexes, read from each selected cell's slot. */
function selectedColumnIndexes(part: OoxmlPart, anchor: MoveAnchor): number[] {
  const topology = readEditableTableTopology(part.root, anchor.tableId);
  if (!topology.ok) return [];
  const selected = new Set(anchor.cellIds);
  const columns = new Set<number>();
  for (const { row, cells } of topology.topology.rows) {
    const slots = buildRowGridSlots(row);
    cells.forEach((cell, index) => {
      const slot = slots[index];
      if (!slot || !selected.has(cell.id)) return;
      for (let step = 0; step < slot.span; step += 1) columns.add(slot.startCol + step);
    });
  }
  return [...columns];
}

/** The refusal at a table edge: merged cells reached it (`widened`), or the columns are there. */
function edgeReason(direction: 'left' | 'right', widened: boolean): string {
  if (widened) return MOVE_COLUMNS_MERGED_TO_EDGE;
  return direction === 'left' ? MOVE_COLUMN_AT_LEFT : MOVE_COLUMN_AT_RIGHT;
}

export function planMoveColumn(
  input: MovePlanInput,
  anchor: MoveAnchor,
  direction: 'left' | 'right',
  explicitGridColumnId?: string
): MovePlan {
  if (input.suggestingAuthor) return refused('unsupported', SUGGESTING_COLUMN_MOVE_REFUSAL);
  const topology = readTableContentTopology(input.part.root, anchor.tableId);
  if (topology.ok && topology.wrapped) return refused('unsupported', WRAPPED_TABLE_REASON);
  if (!topology.ok || !topology.topology.grid) {
    return refused('unsupported', MOVE_COLUMNS_IRREGULAR);
  }
  const columnIds = topology.topology.gridColumns.map((column) => column.id);
  const open = openColumnBoundaries(topology.topology);
  if (!open) return refused('unsupported', MOVE_COLUMNS_IRREGULAR);
  const indexes = explicitGridColumnId
    ? [columnIds.indexOf(explicitGridColumnId)].filter((index) => index >= 0)
    : selectedColumnIndexes(input.part, anchor);
  if (indexes.length === 0) return refused('invalidArgs', 'the table target is no longer valid');
  const start = lastOpenAtOrBefore(open, Math.min(...indexes));
  const end = firstOpenAfter(open, Math.max(...indexes));
  const moved = columnIds.slice(start, end);
  // Grid order is document order; a right-to-left table shows it mirrored.
  const towardStart = (direction === 'left') !== input.visualRtl;
  if (towardStart) {
    if (start === 0) {
      return refused('invalidArgs', edgeReason(direction, Math.min(...indexes) > 0));
    }
    const before = lastOpenAtOrBefore(open, start - 1);
    return validated(
      input,
      {
        op: 'moveTableColumns',
        tableId: anchor.tableId,
        gridColumnIds: moved,
        beforeGridColumnId: columnIds[before]!,
      },
      'column'
    );
  }
  if (end === columnIds.length) {
    return refused('invalidArgs', edgeReason(direction, Math.max(...indexes) + 1 < end));
  }
  const after = firstOpenAfter(open, end);
  return validated(
    input,
    {
      op: 'moveTableColumns',
      tableId: anchor.tableId,
      gridColumnIds: moved,
      beforeGridColumnId: after === columnIds.length ? null : columnIds[after]!,
    },
    'column'
  );
}

/**
 * The run of grid columns a column drag moves, widened to whole spanning groups
 * (`w:gridSpan`, 17.4.17), as `[start, end)` grid indexes, with the grid boundaries a drop
 * can use. `null` when the table has no regular grid.
 */
export function columnMoveRun(
  part: OoxmlPart,
  tableId: string,
  gridColumnId: string
): {
  readonly ids: readonly string[];
  readonly open: readonly boolean[];
  readonly start: number;
  readonly end: number;
} | null {
  const topology = readEditableTableTopology(part.root, tableId);
  if (!topology.ok || !topology.topology.grid) return null;
  const ids = topology.topology.gridColumns.map((column) => column.id);
  const index = ids.indexOf(gridColumnId);
  const open = openColumnBoundaries(topology.topology);
  if (index < 0 || !open) return null;
  return {
    ids,
    open,
    start: lastOpenAtOrBefore(open, index),
    end: firstOpenAfter(open, index),
  };
}

/**
 * A column drag's drop: the dragged column, with the columns a spanning cell joins to it,
 * lands at grid boundary `boundary` (`ids.length` is the end). `null` when the drop leaves the
 * columns where they are. A drop inside a spanning cell is refused with a reason, as the
 * keyboard move refuses a step into one.
 */
export function planColumnDrop(
  input: MovePlanInput,
  tableId: string,
  gridColumnId: string,
  boundary: number
): MovePlan | null {
  if (input.suggestingAuthor) return refused('unsupported', SUGGESTING_COLUMN_MOVE_REFUSAL);
  const run = columnMoveRun(input.part, tableId, gridColumnId);
  if (!run) {
    const read = readTableContentTopology(input.part.root, tableId);
    return refused(
      'unsupported',
      read.ok && read.wrapped ? WRAPPED_TABLE_REASON : MOVE_COLUMNS_IRREGULAR
    );
  }
  const { ids, open, start, end } = run;
  if (boundary >= start && boundary <= end) return null;
  if (!open[boundary]) return refused('unsupported', MOVE_COLUMN_INTO_MERGE);
  return validated(
    input,
    {
      op: 'moveTableColumns',
      tableId,
      gridColumnIds: ids.slice(start, end),
      beforeGridColumnId: boundary >= ids.length ? null : ids[boundary]!,
    },
    'column'
  );
}
