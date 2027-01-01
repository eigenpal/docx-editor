import { createSubtreeAggregateMemo } from '../package/subtree-memo-policy.ts';
import { createTableReadCache } from './table-read-cache.ts';
// Bounded direct-child table topology for store validation (table-editing task 2).
//
// Walks only `w:tbl -> w:tr -> w:tc`, counting visited nodes before allocating result
// arrays. Merge topology is recorded for operation-specific validation rather than refused
// universally — row insertion may proceed beside unrelated vertical merges.

import {
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlTableCellNode,
  type OoxmlTableGridNode,
  type OoxmlTableNode,
  type OoxmlTableRowNode,
} from '../package/ooxml-tree.ts';
import {
  DEFAULT_TABLE_TOPOLOGY_LIMITS,
  resolveTableTopologyLimits,
  type TableTopologyLimits,
} from './table-constraints.ts';
import {
  expandedNameMatches,
  isWmlElement,
  isWmlGridCol,
  wmlChildNamed,
} from './tree-op-table-shared.ts';
import { rowGrid, tableHidesRows } from './tree-op-table-vmerge.ts';
import { tableContentChildren } from '../package/content-control-nodes.ts';
import { readOmitsElements } from '../package/ooxml-read-metadata.ts';
import { isTableWrapper } from './revision-table-children.ts';
import { cachedUniqueNode } from '../package/ooxml-edit.ts';
import { healedRow, healedTableView } from './tree-op-table-heal.ts';

export interface EditableTableTopology {
  readonly table: OoxmlTableNode;
  /** Absent when the authored table omits `w:tblGrid` (common in real exports). */
  readonly grid: OoxmlTableGridNode | undefined;
  readonly gridColumns: readonly OoxmlElement[];
  readonly rows: readonly {
    readonly row: OoxmlTableRowNode;
    readonly cells: readonly OoxmlTableCellNode[];
  }[];
  readonly hasMerge: boolean;
}

export type TableTopologyRejection =
  'unknown-table' | 'duplicate-property-container' | 'duplicate-node-id' | 'resource-limit';

export type EditableTableTopologyResult =
  | { readonly ok: true; readonly topology: EditableTableTopology }
  | { readonly ok: false; readonly reason: TableTopologyRejection; readonly detail?: string };

function hasDuplicateWmlProperty(container: OoxmlElement, localName: string): boolean {
  let seen = false;
  for (const child of container.children) {
    if (!isWmlElement(child, localName)) continue;
    if (seen) return true;
    seen = true;
  }
  return false;
}

function countWmlGridColumns(grid: OoxmlTableGridNode): number {
  let count = 0;
  for (const child of grid.children) {
    if (isWmlGridCol(child)) count += 1;
  }
  return count;
}

function collectWmlGridColumns(grid: OoxmlTableGridNode, columnCount: number): OoxmlElement[] {
  const cols: OoxmlElement[] = [];
  for (const child of grid.children) {
    if (!isWmlGridCol(child)) continue;
    cols.push(child);
    if (cols.length >= columnCount) break;
  }
  return cols;
}

function hasDuplicateWmlGridColumnIds(grid: OoxmlTableGridNode): boolean {
  const seen = new Set<string>();
  for (const child of grid.children) {
    if (!isWmlGridCol(child)) continue;
    if (seen.has(child.id)) return true;
    seen.add(child.id);
  }
  return false;
}

function countDirectCells(row: OoxmlTableRowNode): number {
  let count = 0;
  for (const child of row.children) {
    if (child.kind === 'tableCell') count += 1;
  }
  return count;
}

function reject(reason: TableTopologyRejection, detail?: string): EditableTableTopologyResult {
  return detail === undefined ? { ok: false, reason } : { ok: false, reason, detail };
}

type LookupResult =
  | { readonly ok: true; readonly node: OoxmlNode; readonly visits: number }
  | { readonly ok: false; readonly reason: TableTopologyRejection; readonly detail?: string };

// An unchanged w:tr (CT_Row, ECMA-376 Part 1 §17.4.78) costs the same
// traversal budget. A completed walk below an already matched table also
// proved that none of its descendants repeated that particular table id.
const rowVisits = new WeakMap<OoxmlTableRowNode, { tableId: string; descendants: number }>();

/** Iterative, budgeted lookup that rejects duplicate ids and stack recursion. */
function lookupNodeById(
  root: OoxmlElement,
  nodeId: string,
  maxTraversalNodes: number
): LookupResult {
  const stack: OoxmlNode[] = [root];
  let visits = 0;
  let match: OoxmlNode | undefined;
  const insideTable = root.kind === 'table' && root.id === nodeId;
  let row: OoxmlTableRowNode | undefined;
  let pending = 0;
  let rowStart = 0;

  while (stack.length > 0) {
    if (row && stack.length === pending) {
      rowVisits.set(row, { tableId: nodeId, descendants: visits - rowStart });
      row = undefined;
    }
    if (visits >= maxTraversalNodes) {
      return { ok: false, reason: 'resource-limit', detail: 'traversal' };
    }
    const node = stack.pop()!;
    visits += 1;
    if (node.id === nodeId) {
      if (match !== undefined) {
        return { ok: false, reason: 'duplicate-node-id', detail: nodeId };
      }
      match = node;
    }
    if (node.kind === 'textValue') continue;

    if (insideTable && !row && node.kind === 'tableRow') {
      const known = rowVisits.get(node);
      if (
        known?.tableId === nodeId &&
        known.descendants <= maxTraversalNodes - visits - stack.length
      ) {
        visits += known.descendants;
        continue;
      }
      // Keep counting inside nested tables. The saved stack depth marks
      // the first node after this entire row, including its nested rows.
      row = node;
      pending = stack.length;
      rowStart = visits;
    }

    const childCount = node.children.length;
    const pendingCapacity = maxTraversalNodes - visits - stack.length;
    if (childCount > pendingCapacity) {
      return { ok: false, reason: 'resource-limit', detail: 'traversal' };
    }

    for (let index = childCount - 1; index >= 0; index -= 1) {
      stack.push(node.children[index]!);
    }
  }

  if (row) rowVisits.set(row, { tableId: nodeId, descendants: visits - rowStart });
  if (match === undefined) return { ok: false, reason: 'unknown-table', detail: nodeId };
  return { ok: true, node: match, visits };
}

// Only keep w:trPr (CT_TrPr, ECMA-376 Part 1 §17.4.81) and w:tcPr
// (CT_TcPr, §17.4.69) checks for rows that passed every bound below.
const checkedRows = createSubtreeAggregateMemo<{
  entry: EditableTableTopology['rows'][number];
  hasMerge: boolean;
}>();

const cachedTopology = createTableReadCache<OoxmlNode, EditableTableTopologyResult>();

/**
 * Read the bounded direct-child topology of one typed table node.
 *
 * Only `w:tr` and direct `w:tc` descendants participate. Nested tables inside cells remain
 * independent. Hostile row/column counts are bounded before any result arrays are allocated.
 */
export function readEditableTableTopology(
  root: OoxmlElement,
  tableId: string,
  limits: TableTopologyLimits = DEFAULT_TABLE_TOPOLOGY_LIMITS
): EditableTableTopologyResult {
  const resolved = resolveTableTopologyLimits(limits);
  const table = cachedUniqueNode(root, tableId);
  // Only an existing unique-id index proves that another root has the same target.
  // Keep one revision under its stable properties, never one per undo-history root.
  const owner = table?.kind === 'table' ? wmlChildNamed(table, 'tblPr') : undefined;
  if (!owner || !table) return readTableTopology(root, tableId, resolved);
  return cachedTopology(
    owner,
    table,
    resolved,
    (earlier) =>
      (earlier?.ok && table.kind === 'table'
        ? topologyAfterRowEdits(earlier.topology, table, resolved)
        : null) ?? readTableTopology(root, tableId, resolved)
  );
}

type ContentTopologyResult = EditableTableTopologyResult & { readonly wrapped?: 'rows' | 'cells' };

// A Table.getCell read can follow a read of Table.values for every cell. Reuse
// the result only while the direct topology is current. The table read cache
// retains one such topology per owner, independent of the undo history.
const contentViews = createTableReadCache<EditableTableTopology, ContentTopologyResult>();

/**
 * Reading order includes w:tr and w:tc inside w:customXml and w:sdt
 * (CT_CustomXmlRow, CT_CustomXmlCell, CT_SdtRow, CT_SdtCell, ECMA-376
 * §§17.5.1.5, 17.5.1.4, 17.5.2.30, 17.5.2.32). Keep their original ids.
 * Never use projected child indices to splice the document.
 */
export function readTableContentTopology(
  root: OoxmlElement,
  tableId: string
): ContentTopologyResult {
  const direct = readEditableTableTopology(root, tableId);
  return direct.ok ? tableContentOf(root, direct.topology, DEFAULT_TABLE_TOPOLOGY_LIMITS) : direct;
}

/** Reuse the bounded direct read with its original limits, including for row insertion. */
export function tableContentOf(
  root: OoxmlElement,
  direct: EditableTableTopology,
  limits: TableTopologyLimits
): ContentTopologyResult {
  if (readOmitsElements(root, ['sdt', 'customXml'])) return { ok: true, topology: direct };
  return contentViews(direct, direct.table, limits, () => includeWrappedContent(direct, limits));
}

function includeWrappedContent(
  direct: EditableTableTopology,
  limits: TableTopologyLimits
): ContentTopologyResult {
  // The bounded lookup already counted the complete subtree. Check row
  // and column limits again with all the wrapped content in place.
  const table = direct.table;
  const rows = tableContentChildren(table.children);
  if (
    rows === table.children &&
    !rows.some((row) => row.kind === 'tableRow' && row.children.some(isTableWrapper))
  )
    return { ok: true, topology: direct };
  // Only the direct table and row properties belong to this grid.
  const projected: OoxmlTableNode['children'][number][] = table.children.filter(
    (child) => child.kind === 'tableProperties' || child.kind === 'tableGrid'
  );
  for (const row of rows) {
    if (row.kind !== 'tableRow') {
      // A wrapper beyond the depth limit leaves later coordinates uncertain.
      if (isTableWrapper(row)) return reject('resource-limit', 'row nesting');
      continue;
    }
    const cells = tableContentChildren(row.children);
    if (cells === row.children) {
      projected.push(row);
      continue;
    }
    if (cells.some(isTableWrapper)) return reject('resource-limit', 'cell nesting');
    const children = row.children.filter((child) => expandedNameMatches(child, 'trPr'));
    for (const cell of cells) {
      // Keep unknown markup so a hidden cell still blocks destructive commands.
      if (
        cell.kind === 'tableCell' ||
        (cell.kind === 'generic' && !expandedNameMatches(cell, 'trPr'))
      ) {
        children.push(cell);
      }
    }
    projected.push({ ...row, children });
  }
  const result = topologyFromTable({ ...table, children: projected }, limits);
  if (!result.ok) return result;
  // A cell wrapper can coexist with a row this projection cannot flatten.
  // Never infer that all rows are direct from the projected row count.
  const wrappedRows = result.topology.rows.length !== direct.rows.length || tableHidesRows(table);
  return { ...result, wrapped: wrappedRows ? 'rows' : 'cells' };
}

// The nodes that the lookup of a whole table counted, with the table itself.
const tableVisits = new WeakMap<OoxmlElement, number>();

/** The nodes in `row`, or null when there are more than `most` or one has the id `tableId`. */
function nodesIn(row: OoxmlTableRowNode, tableId: string, most: number): number | null {
  const known = rowVisits.get(row);
  if (known?.tableId === tableId) return known.descendants < most ? known.descendants + 1 : null;
  const stack: OoxmlNode[] = [row];
  let visits = 0;
  while (stack.length > 0) {
    const node = stack.pop()!;
    visits += 1;
    if (node.id === tableId || visits + stack.length > most) return null;
    if (node.kind === 'textValue') continue;
    if (node.children.length > most - visits - stack.length) return null;
    for (const child of node.children) stack.push(child);
  }
  rowVisits.set(row, { tableId, descendants: visits - 1 });
  return visits;
}

/**
 * The topology of `table` when it is the table of `earlier` with new content in some rows, or
 * null when only a full read can tell. One command can mark every row of a table, one edit for
 * each row, and a full read after each edit makes a long table slow. The changed rows get every
 * check that a full read makes.
 */
function topologyAfterRowEdits(
  earlier: EditableTableTopology,
  table: OoxmlTableNode,
  limits: TableTopologyLimits
): EditableTableTopologyResult | null {
  const before = earlier.table.children;
  let visits = tableVisits.get(earlier.table);
  if (visits === undefined || before.length !== table.children.length) return null;
  const rows = earlier.rows.slice();
  let hasMerge = earlier.hasMerge;
  let rowAt = -1;
  for (let at = 0; at < before.length; at += 1) {
    const old = before[at]!;
    const row = table.children[at]!;
    if (old.kind === 'tableRow') rowAt += 1;
    if (old === row) continue;
    if (old.kind !== 'tableRow' || row.kind !== 'tableRow' || healedRow(row) !== row) return null;
    const oldNodes = nodesIn(old, table.id, limits.maxTraversalNodes);
    const nodes = nodesIn(row, table.id, limits.maxTraversalNodes);
    if (oldNodes === null || nodes === null) return null;
    visits += nodes - oldNodes;
    if (hasDuplicateWmlProperty(row, 'trPr')) return null;
    const cells: OoxmlTableCellNode[] = [];
    for (const cell of row.children) {
      if (cell.kind !== 'tableCell') continue;
      if (hasDuplicateWmlProperty(cell, 'tcPr')) return null;
      cells.push(cell);
    }
    if (cells.length > limits.maxColumns) return null;
    const merged = rowGrid(row).hasMerge;
    // The row may have held the only merge of the table.
    if (hasMerge && !merged && rowGrid(old).hasMerge) return null;
    hasMerge ||= merged;
    const entry = { row, cells };
    checkedRows.set(row, { entry, hasMerge: merged }, cells.length);
    rows[rowAt] = entry;
  }
  if (visits > limits.maxTraversalNodes) return null;
  tableVisits.set(table, visits);
  return { ok: true, topology: { ...earlier, table, rows, hasMerge } };
}

function readTableTopology(
  root: OoxmlElement,
  tableId: string,
  limits: TableTopologyLimits = DEFAULT_TABLE_TOPOLOGY_LIMITS
): EditableTableTopologyResult {
  const resolved = resolveTableTopologyLimits(limits);
  // The editor already indexes the whole part. Bound the addressed subtree instead
  // of rejecting a small table because unrelated document content exceeds the budget.
  const cached = cachedUniqueNode(root, tableId);
  if (cached === null) return reject('unknown-table', tableId);
  const lookup = lookupNodeById(
    cached && cached.kind !== 'textValue' ? cached : root,
    tableId,
    resolved.maxTraversalNodes
  );
  if (!lookup.ok) return reject(lookup.reason, lookup.detail);

  const target = lookup.node;
  if (target.kind !== 'table') return reject('unknown-table', tableId);
  if (cached === target) tableVisits.set(target, lookup.visits);

  // The table a table edit acts on: one that heals its repeated containers first.
  return topologyFromTable(healedTableView(target), resolved);
}

function topologyFromTable(
  table: OoxmlTableNode,
  resolved: TableTopologyLimits
): EditableTableTopologyResult {
  // One pass: a deletion of many rows reads the table again for each of them.
  let rowCount = 0;
  let hasProperties = false;
  let gridNode: OoxmlElement | undefined;
  for (const child of table.children) {
    if (child.kind === 'tableRow') rowCount += 1;
    else if (isWmlElement(child, 'tblPr')) {
      if (hasProperties) return reject('duplicate-property-container', 'tblPr');
      hasProperties = true;
    } else if (isWmlElement(child, 'tblGrid')) {
      if (gridNode) return reject('duplicate-property-container', 'tblGrid');
      gridNode = child;
    }
  }
  const grid = gridNode?.kind === 'tableGrid' ? gridNode : undefined;
  if (gridNode !== undefined && grid === undefined) {
    return reject('duplicate-property-container', 'tblGrid');
  }
  if (grid && hasDuplicateWmlGridColumnIds(grid)) {
    return reject('duplicate-node-id', 'gridCol');
  }

  if (rowCount > resolved.maxRows) return reject('resource-limit', 'maxRows');

  const rows: EditableTableTopology['rows'][number][] = [];
  // Where in `rows` each row goes that no earlier read checked. An edit keeps the rows it does
  // not touch, so the others give their entry in this pass.
  const unread: number[] = [];
  let maxCellsInRow = 0;
  let hasMerge = false;
  for (const child of table.children) {
    if (child.kind !== 'tableRow') continue;
    const known = checkedRows.get(child);
    if (known) {
      maxCellsInRow = Math.max(maxCellsInRow, known.entry.cells.length);
      if (known.hasMerge) hasMerge = true;
      rows.push(known.entry);
      continue;
    }
    if (hasDuplicateWmlProperty(child, 'trPr')) {
      return reject('duplicate-property-container', 'trPr');
    }
    const cellCount = countDirectCells(child);
    if (cellCount > maxCellsInRow) maxCellsInRow = cellCount;
    for (const cellChild of child.children) {
      if (cellChild.kind !== 'tableCell') continue;
      if (hasDuplicateWmlProperty(cellChild, 'tcPr')) {
        return reject('duplicate-property-container', 'tcPr');
      }
    }
    unread.push(rows.length);
    rows.push({ row: child, cells: [] });
  }

  const gridColumnCount = grid ? countWmlGridColumns(grid) : 0;
  if (gridColumnCount > resolved.maxColumns || maxCellsInRow > resolved.maxColumns) {
    return reject('resource-limit', 'maxColumns');
  }

  const gridCols = grid ? collectWmlGridColumns(grid, gridColumnCount) : [];

  for (const at of unread) {
    const { row } = rows[at]!;
    const cells: OoxmlTableCellNode[] = [];
    for (const child of row.children) if (child.kind === 'tableCell') cells.push(child);
    const entry = { row, cells };
    const merged = rowGrid(row).hasMerge;
    checkedRows.set(row, { entry, hasMerge: merged }, cells.length);
    if (merged) hasMerge = true;
    rows[at] = entry;
  }

  return {
    ok: true,
    topology: {
      table,
      grid,
      gridColumns: gridCols,
      rows,
      hasMerge,
    },
  };
}
