// Vertical-merge geometry for canonical table rows.
//
// Maps each `w:tc` of a row onto the grid interval it occupies, then reports which of a
// source row's cells sit inside a merge chain that continues across an insertion boundary.
// A row inserted at that boundary repeats `w:vMerge` for exactly those cells, so the
// covering cell grows by one row instead of the chain being severed.

import { createSubtreeAggregateMemo } from '../package/subtree-memo-policy.ts';
import {
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlTableRowNode,
} from '../package/ooxml-tree.ts';
import { gridCountValue, MAX_TABLE_COLUMNS } from './table-constraints.ts';
import { isWmlElement, wmlAttributeValue, wmlChildNamed } from './tree-op-table-shared.ts';
import { type EditableTableTopology } from './tree-op-table-topology.ts';

export type VerticalMergeKind = 'none' | 'restart' | 'continue';

export interface GridCellSlot {
  readonly startCol: number;
  readonly span: number;
  readonly vMergeKind: VerticalMergeKind;
}

const NO_CONTINUATIONS: ReadonlySet<number> = new Set<number>();

function mergeKind(vMerge: OoxmlElement): VerticalMergeKind {
  return wmlAttributeValue(vMerge, 'val') === 'restart' ? 'restart' : 'continue';
}

export function readVMergeKind(cellProperties: OoxmlElement | undefined): VerticalMergeKind {
  const vMerge = cellProperties && wmlChildNamed(cellProperties, 'vMerge');
  return vMerge ? mergeKind(vMerge) : 'none';
}

interface RowGrid {
  readonly slots: readonly GridCellSlot[];
  readonly hasMerge: boolean;
  readonly hasLegacyHorizontalMerge: boolean;
  /** Exclusive end of the last cell. Null if the direct properties cannot prove its position. */
  readonly cellEnd: number | null;
}

// The toolbar checks cell formatting, insertion and splitting on the same
// selection. Share one read of each immutable w:tr (CT_Row, ECMA-376 Part 1
// §17.4.78). Its grid slots do not depend on the preceding rows.
const rowGrids = createSubtreeAggregateMemo<RowGrid>();

export function rowGrid(row: OoxmlTableRowNode): RowGrid {
  const known = rowGrids.get(row);
  if (known) return known;
  const grid = readRowGrid(row);
  rowGrids.set(row, grid, grid.slots.length);
  return grid;
}

/**
 * A w:vMerge continuation (CT_VMerge, §17.4.84) has a physical paragraph
 * but no painted caret. Follow the surviving cells above it at the same
 * grid start, just as layout does. An orphan stays visible in its own row.
 */
export function caretCellAfterRowDeletion(
  rows: EditableTableTopology['rows'],
  index: number,
  cellIndex: number,
  deleted: ReadonlySet<string>
) {
  const entry = rows[index];
  let cell = entry?.cells[cellIndex];
  if (!entry || !cell) return undefined;
  const slot = rowGrid(entry.row).slots[cellIndex];
  if (slot?.vMergeKind !== 'continue') return cell;
  for (let i = index - 1; i >= 0; i--) {
    const above = rows[i]!;
    if (deleted.has(above.row.id)) continue;
    const { slots } = rowGrid(above.row);
    const at = slots.findIndex((other) => other.startCol === slot.startCol);
    const merge = slots[at]?.vMergeKind;
    if (!merge || merge === 'none') break;
    cell = above.cells[at]!;
    if (merge === 'restart') break;
  }
  return cell;
}

// The store puts the caret in the nearest row above the removed interval,
// or the row below it. A w:tr (CT_Row, §17.4.78) can have no cells.
export function rowDeletionCaretCell(
  rows: EditableTableTopology['rows'],
  index: number,
  deleted: ReadonlySet<string>,
  referenceCellId: string | undefined,
  allowSource: boolean,
  previous = index - 1
) {
  const source = rows[index]!.cells;
  const column = referenceCellId ? source.findIndex((cell) => cell.id === referenceCellId) : 0;
  let nearest = previous;
  while (nearest >= 0 && !rows[nearest]!.cells.length) nearest--;
  if (nearest < 0) {
    nearest = index + 1;
    while (nearest < rows.length && !rows[nearest]!.cells.length) nearest++;
  }
  const survivor = rows[nearest];
  // A tracked row stays until review. In an ordinary table with only
  // empty neighbors, keep the existing fallback to the source selection.
  if (!survivor) return allowSource ? (source[column] ?? source[0]) : undefined;
  return caretCellAfterRowDeletion(rows, nearest, survivor.cells[column] ? column : 0, deleted);
}

/** Grid intervals the row's direct w:tc children occupy, in cell order. */
export function buildRowGridSlots(row: OoxmlTableRowNode): readonly GridCellSlot[] {
  return rowGrid(row).slots;
}

/** A caller-supplied cell list may differ from the row's direct children. */
export function buildCellGridSlots(
  row: OoxmlTableRowNode,
  cells: readonly OoxmlNode[]
): readonly GridCellSlot[] {
  return readRowGrid(row, cells).slots;
}

// w:gridBefore (CT_DecimalNumber, §17.4.15), w:gridSpan (CT_DecimalNumber,
// §17.4.17) and w:vMerge (CT_VMerge, §17.4.84). As in wmlChildNamed,
// the first property with the correct namespace wins.
function readRowGrid(row: OoxmlTableRowNode, cells?: readonly OoxmlNode[]): RowGrid {
  let exact = true;
  function gridCount(property: OoxmlElement | undefined, fallback: number): number {
    if (!property) return fallback;
    const value = gridCountValue(wmlAttributeValue(property, 'val'));
    if (value === null || value < fallback || value > MAX_TABLE_COLUMNS) exact = false;
    return Math.min(Math.max(fallback, value ?? fallback), MAX_TABLE_COLUMNS);
  }
  // w:trPr (CT_TrPr, §17.4.81) and w:tcPr (CT_TcPr, §17.4.69) can
  // themselves occur inside a compatibility branch.
  function properties(parent: OoxmlElement, name: 'trPr' | 'tcPr') {
    let found: OoxmlElement | undefined;
    for (const child of parent.children) {
      if (isWmlElement(child, name)) {
        if (found) exact = false;
        found ??= child;
      } else if (wrapsGridProperty(child)) exact = false;
    }
    return found;
  }
  const trPr = properties(row, 'trPr');
  let before: OoxmlElement | undefined;
  for (const prop of trPr?.children ?? []) {
    if (isWmlElement(prop, 'gridBefore')) {
      if (before) exact = false;
      before ??= prop;
    } else if (wrapsGridProperty(prop)) exact = false;
  }
  let cursor = gridCount(before, 0);
  const slots: GridCellSlot[] = [];
  let hasMerge = false;
  let hasLegacyHorizontalMerge = false;
  for (const child of cells ?? row.children) {
    if (child.kind === 'textValue' || (!cells && child.kind !== 'tableCell')) continue;
    const tcPr = properties(child, 'tcPr');
    let width: number | undefined;
    let vMergeKind: VerticalMergeKind = 'none';
    if (tcPr) {
      for (const prop of tcPr.children) {
        if (prop.kind === 'textValue') continue;
        if (prop.namespaceUri !== WML_NAMESPACE_URI) {
          if (wrapsGridProperty(prop)) exact = false;
          continue;
        }
        if (prop.localName === 'gridSpan') {
          if (width !== undefined) exact = false;
          width ??= gridCount(prop, 1);
        } else if (prop.localName === 'vMerge' && vMergeKind === 'none')
          vMergeKind = mergeKind(prop);
        else if (prop.localName === 'hMerge') hasLegacyHorizontalMerge = true;
      }
    }
    const declared = width ?? 1;
    if (declared > 1 || vMergeKind !== 'none') hasMerge = true;
    const span = Math.min(declared, MAX_TABLE_COLUMNS - cursor);
    if (declared !== span) exact = false;
    slots.push({ startCol: cursor, span, vMergeKind });
    cursor += span;
  }
  return {
    slots,
    hasMerge: hasMerge || hasLegacyHorizontalMerge,
    hasLegacyHorizontalMerge,
    cellEnd: exact ? cursor : null,
  };
}

/**
 * Node ceiling for one wrapper scan. Exhausting it — by node count or by breadth — reads as
 * "hides one", so an unreadable subtree refuses the edit instead of slipping past the scan.
 *
 * Sized well clear of {@link MAX_TABLE_COLUMNS} so a legitimately wide row cannot exhaust it
 * on its own cells and read as unreadable.
 */
const WRAPPED_SCAN_NODES = MAX_TABLE_COLUMNS * 4;

/**
 * True for a `w:tc` the grid walk does not count, typed or demoted.
 *
 * A `w:tc` holding content the canonical tree does not admit demotes to `generic` and stays a
 * direct child of the row, so matching on kind alone would miss the very cell that stops the
 * grid cursor. The expanded name is what the walk should have counted, so it is what these
 * ask for. The same holds one level up for `w:tr`.
 */
function isCellLike(node: OoxmlNode): boolean {
  return node.kind === 'tableCell' || isWmlElement(node, 'tc');
}

function isRowLike(node: OoxmlNode): boolean {
  return node.kind === 'tableRow' || isWmlElement(node, 'tr');
}

// w:gridCol (CT_TblGridCol, §17.4.16), w:gridAfter (CT_DecimalNumber,
// §17.4.14) and legacy w:hMerge (CT_HMerge, ECMA-376 Part 4 §14.4.13).
// mc:AlternateContent and mc:ProcessContent (ECMA-376 Part 3 §§7.5, 7.3)
// can supply geometry outside the direct children the grid reader sees.
// Stop at WordprocessingML: paragraphs, nested tables and old revisions
// cannot supply properties to their enclosing cell, row or grid.
const GRID_PROPERTIES = new Set([
  'tblGrid',
  'gridCol',
  'trPr',
  'tcPr',
  'gridBefore',
  'gridAfter',
  'gridSpan',
  'hMerge',
  'vMerge',
]);

export function wrapsGridProperty(node: OoxmlNode): boolean {
  return (
    node.kind !== 'textValue' &&
    node.namespaceUri !== WML_NAMESPACE_URI &&
    node.children.length > 0 &&
    subtreeHolds(node, 'grid')
  );
}

/** Iterative, budgeted, fail-closed search for hidden table structure. */
export function subtreeHolds(root: OoxmlNode, want: 'cell' | 'row' | 'grid'): boolean {
  const matches = want === 'cell' ? isCellLike : isRowLike;
  const stack: OoxmlNode[] = [root];
  let budget = WRAPPED_SCAN_NODES;
  while (stack.length > 0) {
    if (budget <= 0 || stack.length > WRAPPED_SCAN_NODES) return true;
    budget -= 1;
    const node = stack.pop()!;
    if (node.kind === 'textValue') continue;
    if (want === 'grid') {
      if (node.namespaceUri === WML_NAMESPACE_URI) {
        if (GRID_PROPERTIES.has(node.localName)) return true;
        continue;
      }
    } else if (matches(node)) return true;
    if (node.children.length > WRAPPED_SCAN_NODES - stack.length) return true;
    for (const child of node.children) stack.push(child);
  }
  return false;
}

// Include w:tr and w:tc (CT_Row, CT_Tc, §§17.4.78, 17.4.65) inside
// w:sdt (CT_SdtRow, CT_SdtCell, §§17.5.2.30, 17.5.2.32) or
// w:customXml (CT_CustomXmlRow, CT_CustomXmlCell, §§17.5.1.5, 17.5.1.4).
export function tableHidesRows(table: OoxmlElement): boolean {
  return table.children.some((child) => child.kind !== 'tableRow' && subtreeHolds(child, 'row'));
}

// w:gridSpan (CT_DecimalNumber, §17.4.17) can extend w:tblGrid (CT_TblGrid,
// §17.4.48). A command that addresses every declared grid column must
// never delete the whole table if a cell reaches another column.
export function cellsFitGrid(
  topology: EditableTableTopology,
  columns = topology.gridColumns.length
): boolean {
  if (
    tableHidesStructure(topology) ||
    topology.table.children.some(wrapsGridProperty) ||
    topology.grid?.children.some(wrapsGridProperty)
  )
    return false;
  return topology.rows.every(({ row }) => {
    const { cellEnd } = rowGrid(row);
    return cellEnd !== null && cellEnd <= columns;
  });
}

// A merge still uses the grid reader's fallback for a malformed count.
// Only column deletion requires proof of each position.
export function tableHidesStructure(topology: EditableTableTopology): boolean {
  return (
    tableHidesRows(topology.table) || topology.rows.some(({ row }) => rowHidesCellInWrapper(row))
  );
}

/**
 * True when the row holds a `w:tc` inside a cell-level wrapper such as `w:sdt`.
 *
 * {@link buildRowGridSlots} walks direct `w:tc` children only, so a wrapped cell never
 * advances the grid cursor and every later cell maps one column too far left. Callers refuse
 * rather than write a merge marker into a column that carries no chain. The scan has no depth
 * cap — a depth cap would answer "not wrapped" for the one shape it cannot see, which is the
 * wrong way for an attacker-controlled tree to fail. The budget is per direct child, so a row
 * carrying many benign leaf annotations such as `w:bookmarkStart` still inserts.
 */
export function rowHidesCellInWrapper(row: OoxmlTableRowNode): boolean {
  for (const child of row.children) {
    // Only a TYPED cell advances the grid cursor, so a demoted `w:tc` counts as hidden.
    if (child.kind === 'tableCell') continue;
    if (subtreeHolds(child, 'cell')) return true;
  }
  return false;
}

/**
 * True when any cell of the row carries `w:vMerge`, wrapped or not.
 *
 * Reading a marker does not need the grid mapping, so this stays trustworthy on a row whose
 * shape {@link rowHidesCellInWrapper} rejects — which is the point: a hidden marker must not
 * let the boundary read as merge-free. A cell's own children are never walked, so a nested
 * table's merges stay its own. An exhausted budget reads as "merged", fail-closed.
 */
export function rowHasVerticalMerge(
  row: OoxmlTableRowNode,
  only: VerticalMergeKind | 'any' = 'any'
): boolean {
  // Seeded with the row, not its children: a spread would let the breadth check fire before
  // a single node is examined, so a wide row would report "merged" without being read.
  const stack: OoxmlNode[] = [row];
  let budget = WRAPPED_SCAN_NODES;
  while (stack.length > 0) {
    if (budget <= 0 || stack.length > WRAPPED_SCAN_NODES) return true;
    budget -= 1;
    const node = stack.pop()!;
    if (node.kind === 'textValue') continue;
    if (isCellLike(node)) {
      const tcPr = wmlChildNamed(node, 'tcPr');
      const kind = readVMergeKind(tcPr);
      if (kind !== 'none' && (only === 'any' || only === kind)) return true;
      continue;
    }
    for (const child of node.children) stack.push(child);
  }
  return false;
}

/**
 * True when a wrapper hiding a `w:tr` sits between the two rows an insertion reads as
 * adjacent.
 *
 * `EditableTableTopology` lists direct `w:tr` children only, but the new row is spliced by
 * sibling index. A `w:sdt` wrapping a row between them makes the boundary look tighter than
 * it is, so `w:vMerge` would be written against a chain the new row does not actually touch.
 */
export function tableHidesRowBetween(
  table: OoxmlElement,
  upperRowId: string,
  lowerRowId: string
): boolean {
  const upper = table.children.findIndex((child) => child.id === upperRowId);
  const lower = table.children.findIndex((child) => child.id === lowerRowId);
  if (upper === -1 || lower === -1 || lower <= upper + 1) return false;
  for (let index = upper + 1; index < lower; index += 1) {
    if (subtreeHolds(table.children[index]!, 'row')) return true;
  }
  return false;
}

export function gridIntervalsMatchExactly(
  aStart: number,
  aSpan: number,
  bStart: number,
  bSpan: number
): boolean {
  // A file-supplied `w:gridSpan` can push `startCol` to the column ceiling, where the clamp
  // leaves every further cell the same zero-width interval. Those must never match, or a
  // hostile grid steers `w:vMerge` into a column that carries no chain.
  if (aSpan <= 0 || bSpan <= 0) return false;
  return aStart === bStart && aSpan === bSpan;
}

function coveredAcrossBoundary(
  slot: GridCellSlot,
  otherSlots: readonly GridCellSlot[],
  side: 'upper' | 'lower'
): boolean {
  if (side === 'upper') {
    if (slot.vMergeKind === 'none') return false;
    return otherSlots.some(
      (other) =>
        other.vMergeKind === 'continue' &&
        gridIntervalsMatchExactly(slot.startCol, slot.span, other.startCol, other.span)
    );
  }
  if (slot.vMergeKind !== 'continue') return false;
  return otherSlots.some(
    (other) =>
      other.vMergeKind !== 'none' &&
      gridIntervalsMatchExactly(slot.startCol, slot.span, other.startCol, other.span)
  );
}

/**
 * Indexes (in source-row cell order) whose vertical-merge chain spans the insertion
 * boundary. A row inserted there repeats `w:vMerge` for those cells and only those.
 */
export function verticalMergeContinuationCells(
  topology: EditableTableTopology,
  rowIndex: number,
  where: 'above' | 'below'
): ReadonlySet<number> {
  const boundaryIndex = where === 'above' ? rowIndex : rowIndex + 1;
  if (boundaryIndex <= 0 || boundaryIndex >= topology.rows.length) return NO_CONTINUATIONS;
  const upperSlots = buildRowGridSlots(topology.rows[boundaryIndex - 1]!.row);
  const lowerSlots = buildRowGridSlots(topology.rows[boundaryIndex]!.row);
  // The source row is always the boundary's own side: `above` inserts before it, `below` after.
  const side = where === 'above' ? 'lower' : 'upper';
  const sourceSlots = side === 'lower' ? lowerSlots : upperSlots;
  const otherSlots = side === 'lower' ? upperSlots : lowerSlots;
  const continuations = new Set<number>();
  for (let index = 0; index < sourceSlots.length; index += 1) {
    if (coveredAcrossBoundary(sourceSlots[index]!, otherSlots, side)) continuations.add(index);
  }
  return continuations.size === 0 ? NO_CONTINUATIONS : continuations;
}
