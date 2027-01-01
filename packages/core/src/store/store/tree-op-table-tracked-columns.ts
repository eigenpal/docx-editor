// Column insertion and deletion, direct or as a suggestion.
//
// A suggested column is one tracked change: every cell of it holds a `w:cellIns` or `w:cellDel`
// (`CT_TrackChange`, ECMA-376 Part 1 §17.13.5.2, §17.13.5.1) with one shared `w:id`. An inserted
// column is written as a direct insertion writes it, with its `w:gridCol` (§17.4.16); a deleted
// one stays in place until the deletion is accepted, and then leaves its width to a neighbour, as
// any accepted cell deletion does. Rejecting the change gives the table before it
// (`revision-table-columns.ts`).
//
// Two shapes hold no suggestion of their own. Inside the author's own pending table the column
// joins that insertion. Deleting a column that is only the author's own pending insertion takes
// the insertion back.

import { affectsPermissionColumns, affectsCellRanges } from './table-range-markers.ts';
import { readMergeableTable } from './tree-op-table-cell-shape.ts';
import { readOmitsElements } from '../package/ooxml-read-metadata.ts';
import { affectsColumnBookmark } from '../package/bookmark-list.ts';
import {
  applyEdits,
  createNodeIdAllocator,
  insertChildren,
  replaceNode,
  type EditOptions,
  type OoxmlEditResult,
} from '../package/ooxml-edit.ts';
import type { OoxmlElement, OoxmlPart, OoxmlTableCellNode } from '../package/ooxml-tree.ts';
import { wmlFreshNamespaceContextAt } from '../package/wml-namespace.ts';
import type {
  DeleteTableColumnOp,
  FinishColumnCell,
  InsertTableColumnOp,
} from './table-column-op-types.ts';
import { paragraphIdsWithin } from './tree-op-blocks.ts';
import { tableHidesRows } from './tree-op-move-table-rows.ts';
import { fromEdit, TEXT_DEPS } from './tree-op-nodes.ts';
import { nextRevisionId } from './tree-op-revision-ids.ts';
import {
  cellWithMark,
  cellsOverColumn,
  isCellPendingDeletion,
  isRowPendingDeletion,
  markedCellProperties,
  marksBesideRow,
} from './tree-op-table-column-marks.ts';
import {
  addressesMergedColumns,
  applyMergedColumnOp,
  columnCrossesMergedCell,
  validateMergedColumnOp,
} from './tree-op-table-merged-columns.ts';
import {
  freshCellJoiningInsertion,
  hasForeignRevision,
  isOwnPendingRow,
  isOwnPendingTableInsertion,
} from './tree-op-table-pending-insertion.ts';
import { cellJoiningRecord } from './tree-op-table-recorded-properties.ts';
import { wmlAttributeValue, wmlChildNamed } from './tree-op-table-shared.ts';
import { readEditableTableTopology, type EditableTableTopology } from './tree-op-table-topology.ts';
import { rowHidesCellInWrapper } from './tree-op-table-vmerge.ts';
import {
  applyTableColumnOp,
  freshWmlElement,
  mapTopologyRejection,
  tableWithDeclaredWmlBinding,
  trackedRevisionAttributes,
  validateTableColumnOp,
} from './tree-op-tables.ts';
import {
  invalidRevisionAttribution,
  type RevisionAttributionInput,
  type TreeOpRejection,
  type TreeOpResult,
} from './tree-op-types.ts';

type ColumnOp = InsertTableColumnOp | DeleteTableColumnOp;

type TrackedDeletion =
  /** The column's cells take the deletion mark. */
  | { readonly kind: 'mark'; readonly cells: readonly (OoxmlTableCellNode | undefined)[] }
  /** The column is the author's own proposal, so it goes. */
  | { readonly kind: 'remove' }
  | { readonly kind: 'refuse'; readonly reason: TreeOpRejection };

/** Whether a row that loses the cells in `leaving` keeps one that is not pending deletion. */
function keepsCell(
  { row, cells }: EditableTableTopology['rows'][number],
  leaving: ReadonlySet<OoxmlTableCellNode | undefined>
): boolean {
  // A row that is itself pending deletion goes as one, so its cells' marks say nothing here.
  const rowGoes = isRowPendingDeletion(row);
  return cells.some((cell) => !leaving.has(cell) && (rowGoes || !isCellPendingDeletion(cell)));
}

/** Whether a row would keep no cell once the deletions of all these columns are accepted. */
export function deletingColumnsEmptiesRow(
  part: OoxmlPart,
  tableId: string,
  gridColumnIds: readonly string[]
): boolean {
  const read = readEditableTableTopology(part.root, tableId);
  if (!read.ok) return false;
  const { rows, gridColumns } = read.topology;
  const named = new Set(gridColumnIds);
  const columns = gridColumns.flatMap((column, index) =>
    named.has(column.id) ? [cellsOverColumn(rows, index)] : []
  );
  return rows.some((row, index) => {
    const leaving = new Set(columns.map((cells) => cells[index]).filter(Boolean));
    return leaving.size > 0 && !keepsCell(row, leaving);
  });
}

function planDeletion(
  topology: EditableTableTopology,
  gridColumnId: string,
  author: string
): TrackedDeletion {
  const { rows } = topology;
  const column = topology.gridColumns.findIndex((entry) => entry.id === gridColumnId);
  const cells = cellsOverColumn(rows, column);
  const marks = marksBesideRow(rows, cells);
  let own = 0;
  let live = 0;
  for (let index = 0; index < cells.length; index += 1) {
    const cell = cells[index];
    if (!cell) continue;
    const tcPr = wmlChildNamed(cell, 'tcPr');
    if (tcPr && wmlChildNamed(tcPr, 'cellMerge')) {
      return { kind: 'refuse', reason: 'cell-has-revision' };
    }
    const held = marks[index]!;
    if (held.length > 0) {
      const foreign = (mark: OoxmlElement) =>
        mark.localName !== 'cellIns' || wmlAttributeValue(mark, 'author') !== author;
      if (held.some(foreign)) {
        return { kind: 'refuse', reason: 'cell-has-revision' };
      }
      own += 1;
    } else if (!isOwnPendingRow(rows[index]!.row, author)) live += 1;
  }
  // The column also counts as the last one when every other is pending deletion.
  const last = rows.some((row, index) => cells[index] && !keepsCell(row, new Set([cells[index]])));
  // Another author's pending work inside the column is not this author's to take back.
  if (live === 0 && !cells.some((cell) => cell && hasForeignRevision(cell, author))) {
    return last ? { kind: 'refuse', reason: 'block-required' } : { kind: 'remove' };
  }
  // A cell holds one mark, so a column pending in some rows only cannot take another.
  if (own > 0) return { kind: 'refuse', reason: 'cell-has-revision' };
  if (last) return { kind: 'refuse', reason: 'block-required' };
  return { kind: 'mark', cells };
}

/**
 * Whether no row would hold a mark of the change: a grid can have columns past the end of every
 * row. A row takes a cell of an inserted column when its cells reach the column's left edge.
 */
function leavesNoMark({ rows, gridColumns }: EditableTableTopology, op: ColumnOp): boolean {
  if (!('gridColumnId' in op)) return false;
  const named = gridColumns.findIndex((entry) => entry.id === op.gridColumnId);
  const column = op.op === 'insertTableColumn' && op.where === 'left' ? named - 1 : named;
  return column >= 0 && !cellsOverColumn(rows, column).some(Boolean);
}

/** What a tracked column op refuses beyond what the direct one does. */
function trackedColumnRejection(
  part: OoxmlPart,
  op: ColumnOp,
  revision: RevisionAttributionInput
): TreeOpRejection | null {
  if (isOwnPendingTableInsertion(part.root, op.tableId, revision.author)) return null;
  const read = readEditableTableTopology(part.root, op.tableId);
  if (!read.ok) return mapTopologyRejection(read.reason);
  // A row or a cell inside a content control (`w:sdt`, ECMA-376 Part 1 §17.5.2) would take no
  // mark, so neither decision would give a whole column.
  const { table, rows } = read.topology;
  if (tableHidesRows(table) || rows.some(({ row }) => rowHidesCellInWrapper(row))) {
    return 'row-hides-cell';
  }
  // The span and width of the merged cell would change, and no mark records either: only the
  // cells of a column carry its insertion or deletion.
  if (columnCrossesMergedCell(part, op)) return 'merged-cell-crosses-column';
  if (leavesNoMark(read.topology, op)) return 'unsupported-revision';
  if (op.op === 'insertTableColumn') return null;
  const planned = planDeletion(read.topology, op.gridColumnId, revision.author);
  return planned.kind === 'refuse' ? planned.reason : null;
}

function wouldChangeTableRange(part: OoxmlPart, op: ColumnOp): boolean {
  if (readOmitsElements(part.root, ['bookmarkStart', 'bookmarkEnd', 'permStart', 'permEnd']))
    return false;
  const read = readEditableTableTopology(part.root, op.tableId);
  if (!read.ok) return false;
  const { gridColumns, rows, hasMerge } = read.topology;
  const column =
    'gridColumnId' in op
      ? gridColumns.findIndex((entry) => entry.id === op.gridColumnId)
      : (rows[0]?.cells.findIndex((cell) => cell.id === op.referenceCellId) ?? -1);
  if (column < 0) return false;
  const boundary = column + (op.op === 'insertTableColumn' && op.where === 'right' ? 1 : 0);
  if (
    affectsPermissionColumns(part, read.topology, boundary) ||
    affectsColumnBookmark(part, op.tableId, (range) => boundary <= range.last)
  )
    return true;
  if (op.op !== 'deleteTableColumn') return false;
  // A span that narrows keeps its content. A one-column cell leaves with
  // its markers, even when it is outside the saved column bounds.
  if (!hasMerge)
    return affectsCellRanges(
      part,
      op.tableId,
      rows.flatMap((row) => row.cells[column] ?? [])
    );
  const merged = readMergeableTable(part, op.tableId);
  if (!merged.ok) return true;
  return affectsCellRanges(
    part,
    op.tableId,
    merged.table.index.placed
      .filter((entry) => entry.startCol === column && entry.endCol === column)
      .map((entry) => entry.cell)
  );
}

export function validateColumnOp(part: OoxmlPart, op: ColumnOp): TreeOpRejection | null {
  if (op.revision !== undefined && invalidRevisionAttribution(op.revision)) {
    return 'invalid-property-value';
  }
  const direct = addressesMergedColumns(part, op)
    ? validateMergedColumnOp(part, op)
    : validateTableColumnOp(part, op);
  if (direct) return direct;
  if (wouldChangeTableRange(part, op)) return 'unsupported';
  if (op.revision === undefined) return null;
  return trackedColumnRejection(part, op, op.revision);
}

function applyDirect(
  part: OoxmlPart,
  op: ColumnOp,
  options?: EditOptions,
  finish: FinishColumnCell = (cell) => cell
): TreeOpResult {
  const joined: FinishColumnCell = (cell, source, nextId, wml) =>
    cellJoiningRecord(finish(cell, source, nextId, wml), source, nextId);
  return addressesMergedColumns(part, op)
    ? applyMergedColumnOp(part, op, options, joined)
    : applyTableColumnOp(part, op, options, joined);
}

/** The first paragraph the caret can take beside a deleted column: to its right, else left. */
function caretBeside(
  topology: EditableTableTopology,
  deleted: readonly (OoxmlTableCellNode | undefined)[]
): string | undefined {
  const { cells } = topology.rows[0]!;
  const at = deleted[0] ? cells.indexOf(deleted[0]) : -1;
  const beside = at === -1 ? cells : [...cells.slice(at + 1), ...cells.slice(0, at).reverse()];
  const stays = beside.find((cell) => !isCellPendingDeletion(cell)) ?? beside[0];
  return stays && paragraphIdsWithin(stays)[0];
}

function applyTrackedDeletion(
  part: OoxmlPart,
  op: DeleteTableColumnOp,
  revision: RevisionAttributionInput,
  options?: EditOptions
): TreeOpResult {
  const read = readEditableTableTopology(part.root, op.tableId);
  if (!read.ok) return { ok: false, reason: mapTopologyRejection(read.reason) };
  const { topology } = read;
  const planned = planDeletion(topology, op.gridColumnId, revision.author);
  if (planned.kind === 'refuse') return { ok: false, reason: planned.reason };
  if (planned.kind === 'remove') return applyDirect(part, op, options);
  const caret = caretBeside(topology, planned.cells);
  if (!caret) return { ok: false, reason: 'tree-invariant' };

  const wml = wmlFreshNamespaceContextAt(part, topology.table);
  const nextId = createNodeIdAllocator(part);
  const attributes = trackedRevisionAttributes(nextRevisionId(part)(), revision, wml);
  const dirty = [topology.table.id];
  const edits: ((current: OoxmlPart) => OoxmlEditResult)[] = [];
  const bound = tableWithDeclaredWmlBinding(topology.table, part, wml);
  if (bound !== topology.table) {
    edits.push((current) => replaceNode(current, topology.table.id, bound, options));
  }
  // Each write names only the cell's own properties, so a collaborator typing in the column
  // keeps the text.
  planned.cells.forEach((cell, index) => {
    if (!cell) return;
    const mark = freshWmlElement('cellDel', nextId, wml, attributes);
    const own: OoxmlElement | undefined = wmlChildNamed(cell, 'tcPr');
    const properties = markedCellProperties(own, mark, nextId, wml);
    dirty.push(topology.rows[index]!.row.id, cell.id);
    edits.push((current) =>
      own
        ? replaceNode(current, own.id, properties, options)
        : insertChildren(current, cell.id, 0, [properties], options)
    );
  });
  return fromEdit(applyEdits(part, edits, options), {
    dirty,
    created: [],
    deleted: [],
    dependencyKeys: TEXT_DEPS,
    impact: 'flow-structural',
    caret: { paragraphId: caret },
  });
}

export function applyColumnOp(part: OoxmlPart, op: ColumnOp, options?: EditOptions): TreeOpResult {
  const { revision } = op;
  if (revision === undefined) {
    if (wouldChangeTableRange(part, op)) return { ok: false, reason: 'unsupported' };
    return applyDirect(part, op, options);
  }
  const rejection = validateColumnOp(part, op);
  if (rejection) return { ok: false, reason: rejection };
  if (isOwnPendingTableInsertion(part.root, op.tableId, revision.author)) {
    return applyDirect(part, op, options, freshCellJoiningInsertion);
  }
  if (op.op === 'deleteTableColumn') return applyTrackedDeletion(part, op, revision, options);
  // One id for the whole column, so it is one suggestion however many rows it crosses.
  const revisionId = nextRevisionId(part)();
  return applyDirect(part, op, options, (cell, _source, nextId, wml) =>
    cellWithMark(
      cell,
      freshWmlElement('cellIns', nextId, wml, trackedRevisionAttributes(revisionId, revision, wml)),
      nextId,
      wml
    )
  );
}
