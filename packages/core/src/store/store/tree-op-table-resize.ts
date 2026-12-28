// Pointer resize operations for canonical tables: an internal column divider, the outer
// right edge, and a row height.

import {
  applyEdits,
  createNodeIdAllocator,
  insertChildren,
  replaceNode,
  type EditOptions,
} from '../package/ooxml-edit.ts';
import {
  wmlFreshNamespaceContextAt,
  type WmlFreshNamespaceContext,
} from '../package/wml-namespace.ts';
import {
  WML_NAMESPACE_URI,
  type OoxmlAttribute,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPart,
  type OoxmlTableCellNode,
  type OoxmlTableRowNode,
} from '../package/ooxml-tree.ts';
import {
  DEFAULT_TABLE_TOPOLOGY_LIMITS,
  MAX_TABLE_COLUMN_WIDTH_TWIPS,
  MAX_TABLE_WIDTH_TWIPS,
  MIN_TABLE_COLUMN_WIDTH_TWIPS,
  resolveTableTopologyLimits,
  type TableTopologyLimits,
} from './table-constraints.ts';
import {
  patchTblGridColumn,
  patchTblPrChild,
  patchTcPrChild,
  patchTrPrChild,
} from './tree-op-table-properties.ts';
import {
  pointerResizeTopology,
  resizedGridCells,
  resizedTrailingWidths,
  tableResizeMinimums,
  validateTableResizeGrid,
} from './table-resize-grid.ts';
import { readTwipsMeasure } from '../units.ts';
import { paragraphIdsWithin } from './tree-op-blocks.ts';
import { fromEdit, TEXT_DEPS } from './tree-op-nodes.ts';
import { withRecordedProperties } from './tree-op-table-recorded-properties.ts';
import { wmlAttributeValue, wmlChildNamed } from './tree-op-table-shared.ts';
import { readEditableTableTopology, type EditableTableTopology } from './tree-op-table-topology.ts';
import {
  freshWmlElement,
  hasOwnOpKey,
  mapTopologyRejection,
  ownNonEmptyString,
  resolveGridColumnIndex,
  tableWithDeclaredWmlBinding,
  tblGridChildInsertIndex,
} from './tree-op-tables.ts';
import type { TreeOpEffect, TreeOpRejection, TreeOpResult } from './tree-op-types.ts';

export type TableResizeDocOp =
  | {
      readonly op: 'setTableColumnWidths';
      readonly tableId: string;
      readonly leftGridColumnId: string;
      readonly rightGridColumnId: string;
      readonly leftWidthTwips: number;
      readonly rightWidthTwips: number;
      readonly layoutWidthsTwips?: readonly number[];
    }
  | {
      readonly op: 'setTableRightEdgeWidth';
      readonly tableId: string;
      readonly gridColumnId: string;
      readonly columnWidthTwips: number;
      readonly tableWidthTwips: number;
      readonly layoutWidthsTwips?: readonly number[];
    }
  | {
      readonly op: 'setTableRowHeight';
      readonly tableId: string;
      readonly rowId: string;
      readonly heightTwips: number;
    };

function ownResizeWidthTwips(op: object, key: string): number | null {
  if (!hasOwnOpKey(op, key)) return null;
  const value = (op as Record<string, unknown>)[key];
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) return null;
  // The minimum depends on the cells that end or start at this grid line.
  if (value < 1 || value > MAX_TABLE_COLUMN_WIDTH_TWIPS) return null;
  return value;
}

function ownTableWidthTwips(op: object, key: string): number | null {
  if (!hasOwnOpKey(op, key)) return null;
  const value = (op as Record<string, unknown>)[key];
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) return null;
  if (value < MIN_TABLE_COLUMN_WIDTH_TWIPS || value > MAX_TABLE_WIDTH_TWIPS) return null;
  return value;
}

function readGridColWidthTwips(column: OoxmlElement): number | null {
  const value = readTwipsMeasure(wmlAttributeValue(column, 'w'));
  return value !== null && value >= 0 ? value : null;
}

function gridColWithWidth(
  column: OoxmlElement,
  widthTwips: number,
  wml: WmlFreshNamespaceContext
): OoxmlElement {
  const widthStr = String(widthTwips);
  const attributes = column.attributes.filter(
    (attribute) => !(attribute.namespaceUri === WML_NAMESPACE_URI && attribute.localName === 'w')
  );
  attributes.push({
    kind: 'genericExtension',
    namespaceUri: WML_NAMESPACE_URI,
    localName: 'w',
    prefix: wml.attributePrefix,
    value: widthStr,
  } as const);
  return Object.freeze({ ...column, attributes }) as OoxmlElement;
}

function freshWidthDxaElement(
  localName: string,
  nextId: () => string,
  wml: WmlFreshNamespaceContext,
  widthTwips: number
): OoxmlElement {
  return freshWmlElement(localName, nextId, wml, [
    {
      kind: 'genericExtension',
      namespaceUri: WML_NAMESPACE_URI,
      localName: 'w',
      prefix: wml.attributePrefix,
      value: String(widthTwips),
    } as const,
    {
      kind: 'genericExtension',
      namespaceUri: WML_NAMESPACE_URI,
      localName: 'type',
      prefix: wml.attributePrefix,
      value: 'dxa',
    } as const,
  ]);
}

function freshTblLayoutFixed(nextId: () => string, wml: WmlFreshNamespaceContext): OoxmlElement {
  return freshWmlElement('tblLayout', nextId, wml, [
    {
      kind: 'genericExtension',
      namespaceUri: WML_NAMESPACE_URI,
      localName: 'type',
      prefix: wml.attributePrefix,
      value: 'fixed',
    } as const,
  ]);
}

/**
 * What a column resize writes to `w:tblPr`. A resize from the laid-out widths keeps
 * `w:tblLayout` (17.4.52), so an autofit table stays autofit. A resize from the stored grid
 * sets fixed layout, so the grid it writes is the grid that lays out.
 */
interface TblPrResize {
  readonly fixedLayout: boolean;
  /** New `w:tblW` (17.4.63) in twips, written as `dxa`; absent keeps the table width. */
  readonly tableWidthTwips?: number;
}

function buildResizedTblPr(
  table: OoxmlElement,
  nextId: () => string,
  wml: WmlFreshNamespaceContext,
  { fixedLayout, tableWidthTwips }: TblPrResize
):
  | { readonly ok: true; readonly tblPr: OoxmlElement; readonly insert: boolean }
  | { readonly ok: false } {
  const existing = wmlChildNamed(table, 'tblPr');
  let tblPr = existing ?? freshWmlElement('tblPr', nextId, wml, [], []);
  if (fixedLayout) {
    const layoutPatch = patchTblPrChild(tblPr, freshTblLayoutFixed(nextId, wml));
    if (!layoutPatch.ok) return { ok: false };
    tblPr = layoutPatch.container;
  }
  if (tableWidthTwips !== undefined) {
    const widthPatch = patchTblPrChild(
      tblPr,
      freshWidthDxaElement('tblW', nextId, wml, tableWidthTwips)
    );
    if (!widthPatch.ok) return { ok: false };
    tblPr = widthPatch.container;
  }
  return { ok: true, tblPr, insert: existing === undefined };
}

function queueTblPrResizeEdits(
  edits: ((current: OoxmlPart) => ReturnType<typeof replaceNode | typeof insertChildren>)[],
  table: OoxmlElement,
  nextId: () => string,
  wml: WmlFreshNamespaceContext,
  options: EditOptions | undefined,
  resize: TblPrResize
): TreeOpRejection | null {
  if (!resize.fixedLayout && resize.tableWidthTwips === undefined) return null;
  const existingTblPr = wmlChildNamed(table, 'tblPr');
  const built = buildResizedTblPr(table, nextId, wml, resize);
  if (!built.ok) return 'tree-invariant';
  if (built.insert) {
    edits.push((current) =>
      insertChildren(current, table.id, tblGridChildInsertIndex(table), [built.tblPr], options)
    );
    return null;
  }
  if (built.tblPr !== existingTblPr) {
    edits.push((current) => replaceNode(current, existingTblPr!.id, built.tblPr, options));
  }
  return null;
}

function patchCellTcWidthDxa(
  cell: OoxmlTableCellNode,
  widthTwips: number,
  nextId: () => string,
  wml: WmlFreshNamespaceContext
): OoxmlTableCellNode {
  const tcW = freshWidthDxaElement('tcW', nextId, wml, widthTwips);
  const existingTcPr = wmlChildNamed(cell, 'tcPr');
  if (existingTcPr) {
    const patched = patchTcPrChild(existingTcPr, tcW);
    if (!patched.ok) return cell;
    if (patched.container === existingTcPr) return cell;
    const tcPr = withRecordedProperties(existingTcPr, patched.container, nextId);
    const children = cell.children.map((child) => (child === existingTcPr ? tcPr : child));
    return Object.freeze({ ...cell, children }) as OoxmlTableCellNode;
  }
  const tcPr = freshWmlElement('tcPr', nextId, wml, [], [tcW]);
  let insertAt = 0;
  for (let index = 0; index < cell.children.length; index += 1) {
    const child = cell.children[index]!;
    if (child.kind === 'paragraph' || child.kind === 'table') break;
    insertAt = index + 1;
  }
  const children: OoxmlNode[] = [...cell.children];
  children.splice(insertAt, 0, tcPr);
  return Object.freeze({ ...cell, children }) as OoxmlTableCellNode;
}

function validateResizeGridReadable(topology: EditableTableTopology): TreeOpRejection | null {
  if (!topology.grid || topology.gridColumns.length === 0) return 'unknown-grid-column';
  for (const column of topology.gridColumns) {
    if (readGridColWidthTwips(column) === null) return 'tree-invariant';
  }
  return null;
}

function validateSetTableColumnWidthsShape(
  op: Extract<TableResizeDocOp, { op: 'setTableColumnWidths' }>
): TreeOpRejection | null {
  if (!ownNonEmptyString(op, 'leftGridColumnId')) return 'invalidArgs';
  if (!ownNonEmptyString(op, 'rightGridColumnId')) return 'invalidArgs';
  if (ownResizeWidthTwips(op, 'leftWidthTwips') === null) return 'invalidArgs';
  if (ownResizeWidthTwips(op, 'rightWidthTwips') === null) return 'invalidArgs';
  if (op.leftGridColumnId === op.rightGridColumnId) return 'invalidArgs';
  return validateLayoutWidthsShape(op);
}

/** `layoutWidthsTwips`, when sent: whole positive twips per column, within the table limit. */
function validateLayoutWidthsShape(op: object): TreeOpRejection | null {
  const widths = (op as Record<string, unknown>).layoutWidthsTwips;
  if (!hasOwnOpKey(op, 'layoutWidthsTwips') || widths === undefined) return null;
  if (!Array.isArray(widths) || widths.length === 0) return 'invalidArgs';
  let total = 0;
  for (const width of widths as unknown[]) {
    if (typeof width !== 'number' || !Number.isInteger(width)) return 'invalidArgs';
    if (width < 1 || width > MAX_TABLE_COLUMN_WIDTH_TWIPS) return 'invalidArgs';
    total += width;
  }
  return total > MAX_TABLE_WIDTH_TWIPS ? 'invalidArgs' : null;
}

/**
 * The widths a column resize starts from, in grid order: the laid-out widths when the op
 * sends them, otherwise each `w:gridCol` (17.4.16).
 */
function resizeStartWidths(
  topology: EditableTableTopology,
  op: { readonly layoutWidthsTwips?: readonly number[] }
): readonly number[] | null {
  if (op.layoutWidthsTwips !== undefined) {
    return op.layoutWidthsTwips.length === topology.gridColumns.length
      ? op.layoutWidthsTwips
      : null;
  }
  return topology.gridColumns.map((column) => readGridColWidthTwips(column)!);
}

function validateSetTableRightEdgeWidthShape(
  op: Extract<TableResizeDocOp, { op: 'setTableRightEdgeWidth' }>
): TreeOpRejection | null {
  if (!ownNonEmptyString(op, 'gridColumnId')) return 'invalidArgs';
  if (ownResizeWidthTwips(op, 'columnWidthTwips') === null) return 'invalidArgs';
  if (ownTableWidthTwips(op, 'tableWidthTwips') === null) return 'invalidArgs';
  return validateLayoutWidthsShape(op);
}

function validateSetTableRowHeightShape(
  op: Extract<TableResizeDocOp, { op: 'setTableRowHeight' }>
): TreeOpRejection | null {
  if (!ownNonEmptyString(op, 'rowId')) return 'invalidArgs';
  if (!hasOwnOpKey(op, 'heightTwips')) return 'invalidArgs';
  if (
    typeof op.heightTwips !== 'number' ||
    !Number.isInteger(op.heightTwips) ||
    op.heightTwips < 20 ||
    op.heightTwips > 31_680
  ) {
    return 'invalidArgs';
  }
  return null;
}

export function validateTableResizeOp(
  part: OoxmlPart,
  op: TableResizeDocOp,
  limits: TableTopologyLimits = DEFAULT_TABLE_TOPOLOGY_LIMITS
): TreeOpRejection | null {
  if (!ownNonEmptyString(op, 'tableId')) return 'invalidArgs';

  const shape =
    op.op === 'setTableColumnWidths'
      ? validateSetTableColumnWidthsShape(op)
      : op.op === 'setTableRightEdgeWidth'
        ? validateSetTableRightEdgeWidthShape(op)
        : validateSetTableRowHeightShape(op);
  if (shape) return shape;

  const resolved = resolveTableTopologyLimits(limits);
  const topologyResult = readEditableTableTopology(part.root, op.tableId, resolved);
  if (!topologyResult.ok) return mapTopologyRejection(topologyResult.reason);

  if (op.op === 'setTableRowHeight') {
    return topologyResult.topology.rows.some((entry) => entry.row.id === op.rowId)
      ? null
      : 'unknown-row';
  }

  const topology = pointerResizeTopology(topologyResult.topology);
  const regular = validateTableResizeGrid(topology, true);
  if (regular) return regular;

  const readable = validateResizeGridReadable(topology);
  if (readable) return readable;

  const start = resizeStartWidths(topology, op);
  if (!start) return 'invalidArgs';
  const minimums = tableResizeMinimums(topology, start);

  if (op.op === 'setTableColumnWidths') {
    const leftIndex = resolveGridColumnIndex(topology, op.leftGridColumnId);
    const rightIndex = resolveGridColumnIndex(topology, op.rightGridColumnId);
    if (leftIndex === null || rightIndex === null) return 'unknown-grid-column';
    if (rightIndex !== leftIndex + 1) return 'invalidArgs';

    const leftCurrent = start[leftIndex]!;
    const rightCurrent = start[rightIndex]!;
    const leftWidth = op.leftWidthTwips;
    const rightWidth = op.rightWidthTwips;
    if (leftWidth < minimums[leftIndex]!.end || rightWidth < minimums[rightIndex]!.start)
      return 'invalidArgs';
    if (leftWidth + rightWidth !== leftCurrent + rightCurrent) return 'invalidArgs';
    if (leftWidth === leftCurrent && rightWidth === rightCurrent) return 'invalidArgs';
    return null;
  }

  const lastIndex = topology.gridColumns.length - 1;
  const columnIndex = resolveGridColumnIndex(topology, op.gridColumnId);
  if (columnIndex === null) return 'unknown-grid-column';
  if (columnIndex !== lastIndex) return 'invalidArgs';
  if (op.columnWidthTwips < minimums[lastIndex]!.end) return 'invalidArgs';

  const lastCurrent = start[lastIndex]!;
  const currentTotal = start.reduce((sum, width) => sum + width, 0);
  if (op.columnWidthTwips === lastCurrent && op.tableWidthTwips === currentTotal)
    return 'invalidArgs';

  const expectedTotal = currentTotal - lastCurrent + op.columnWidthTwips;
  if (op.tableWidthTwips !== expectedTotal) return 'invalidArgs';
  return null;
}

type ColumnResizeOp = Extract<
  TableResizeDocOp,
  { op: 'setTableColumnWidths' | 'setTableRightEdgeWidth' }
>;

/** Own `w:tblW` (17.4.63) of type `dxa`: a stated width in twips that a resize keeps in step. */
function hasDxaTableWidth(table: OoxmlElement): boolean {
  const tblPr = wmlChildNamed(table, 'tblPr');
  const tblW = tblPr && wmlChildNamed(tblPr, 'tblW');
  return tblW !== undefined && wmlAttributeValue(tblW, 'type') === 'dxa';
}

/**
 * New width of each grid column that the op writes, by grid index. With laid-out widths, every
 * column takes its painted width, so the columns that the user did not drag stay where they are.
 */
function resizedWidths(
  topology: EditableTableTopology,
  op: ColumnResizeOp
): ReadonlyMap<number, number> | null {
  const widths = new Map<number, number>(op.layoutWidthsTwips?.map((width, i) => [i, width]));
  if (op.op === 'setTableColumnWidths') {
    const left = resolveGridColumnIndex(topology, op.leftGridColumnId);
    const right = resolveGridColumnIndex(topology, op.rightGridColumnId);
    if (left === null || right === null) return null;
    widths.set(left, op.leftWidthTwips);
    widths.set(right, op.rightWidthTwips);
    return widths;
  }
  const last = resolveGridColumnIndex(topology, op.gridColumnId);
  if (last === null || last !== topology.gridColumns.length - 1) return null;
  widths.set(last, op.columnWidthTwips);
  return widths;
}

function tblPrResizeOf(topology: EditableTableTopology, op: ColumnResizeOp): TblPrResize {
  const fromLayout = op.layoutWidthsTwips !== undefined;
  if (op.op === 'setTableRightEdgeWidth') {
    return { fixedLayout: !fromLayout, tableWidthTwips: op.tableWidthTwips };
  }
  if (!fromLayout) return { fixedLayout: true };
  if (!hasDxaTableWidth(topology.table)) return { fixedLayout: false };
  const total = op.layoutWidthsTwips!.reduce((sum, width) => sum + width, 0);
  return { fixedLayout: false, tableWidthTwips: total };
}

function applyColumnResize(
  part: OoxmlPart,
  op: ColumnResizeOp,
  options?: EditOptions,
  limits: TableTopologyLimits = DEFAULT_TABLE_TOPOLOGY_LIMITS
): TreeOpResult {
  const rejection = validateTableResizeOp(part, op, limits);
  if (rejection) return { ok: false, reason: rejection };

  const topologyResult = readEditableTableTopology(
    part.root,
    op.tableId,
    resolveTableTopologyLimits(limits)
  );
  if (!topologyResult.ok) return { ok: false, reason: mapTopologyRejection(topologyResult.reason) };

  const topology = pointerResizeTopology(topologyResult.topology);
  const widths = resizedWidths(topology, op);
  if (!widths || !topology.grid) return { ok: false, reason: 'unknown-grid-column' };

  const wml = wmlFreshNamespaceContextAt(part, topology.table);
  const targetTable = tableWithDeclaredWmlBinding(topology.table, part, wml);
  const nextId = createNodeIdAllocator(part);

  let patchedGrid: OoxmlElement = topology.grid;
  for (const [index, width] of widths) {
    const column = topology.gridColumns[index]!;
    if (readGridColWidthTwips(column) === width) continue;
    const gridPatch = patchTblGridColumn(
      patchedGrid,
      column.id,
      gridColWithWidth(column, width, wml)
    );
    if (!gridPatch.ok) {
      return {
        ok: false,
        reason:
          gridPatch.reason === 'unknown-grid-column' ? 'unknown-grid-column' : 'tree-invariant',
      };
    }
    patchedGrid = gridPatch.grid;
  }

  const edits: ((current: OoxmlPart) => ReturnType<typeof replaceNode | typeof insertChildren>)[] =
    [];
  if (targetTable !== topology.table) {
    edits.push((current) => replaceNode(current, topology.table.id, targetTable, options));
  }
  if (patchedGrid !== topology.grid) {
    edits.push((current) => replaceNode(current, topology.grid!.id, patchedGrid, options));
  }
  const tblPrRejection = queueTblPrResizeEdits(
    edits,
    targetTable,
    nextId,
    wml,
    options,
    tblPrResizeOf(topology, op)
  );
  if (tblPrRejection) return { ok: false, reason: tblPrRejection };

  for (const { properties, width } of resizedTrailingWidths(topology, widths)) {
    const patched = patchTrPrChild(properties, freshWidthDxaElement('wAfter', nextId, wml, width));
    if (!patched.ok) return { ok: false, reason: 'tree-invariant' };
    edits.push((current) => replaceNode(current, properties.id, patched.container, options));
  }
  for (const { cell, width } of resizedGridCells(topology, widths)) {
    const patched = patchCellTcWidthDxa(cell, width, nextId, wml);
    if (patched !== cell)
      edits.push((current) => replaceNode(current, patched.id, patched, options));
  }

  const effect: TreeOpEffect = {
    dirty: [topology.table.id, topology.grid.id, ...topology.rows.map((entry) => entry.row.id)],
    created: [],
    deleted: [],
    dependencyKeys: TEXT_DEPS,
    impact: 'flow-structural',
  };

  return fromEdit(applyEdits(part, edits, options), effect);
}

function applySetTableRowHeight(
  part: OoxmlPart,
  op: Extract<TableResizeDocOp, { op: 'setTableRowHeight' }>,
  options?: EditOptions
): TreeOpResult {
  const rejection = validateTableResizeOp(part, op);
  if (rejection) return { ok: false, reason: rejection };

  const topologyResult = readEditableTableTopology(part.root, op.tableId);
  if (!topologyResult.ok) return { ok: false, reason: mapTopologyRejection(topologyResult.reason) };
  const row = topologyResult.topology.rows.find((entry) => entry.row.id === op.rowId)?.row;
  if (!row) return { ok: false, reason: 'unknown-row' };

  const nextId = createNodeIdAllocator(part);
  const wml = wmlFreshNamespaceContextAt(part, row);
  const attribute = (localName: string, value: string): OoxmlAttribute => ({
    kind: 'genericExtension',
    namespaceUri: WML_NAMESPACE_URI,
    localName,
    prefix: wml.attributePrefix,
    value,
  });
  const trHeight = freshWmlElement('trHeight', nextId, wml, [
    attribute('val', String(op.heightTwips)),
    attribute('hRule', 'exact'),
  ]);
  const existingTrPr = wmlChildNamed(row, 'trPr');
  const trPr = existingTrPr ?? freshWmlElement('trPr', nextId, wml, []);
  const patched = patchTrPrChild(trPr, trHeight);
  if (!patched.ok) return { ok: false, reason: 'tree-invariant' };
  const children = existingTrPr
    ? row.children.map((child) => (child === existingTrPr ? patched.container : child))
    : [patched.container, ...row.children];
  const resizedRow = Object.freeze({ ...row, children }) as OoxmlTableRowNode;
  const effect: TreeOpEffect = {
    dirty: [row.id, ...paragraphIdsWithin(row)],
    created: [],
    deleted: [],
    dependencyKeys: TEXT_DEPS,
    impact: 'flow-structural',
  };
  return fromEdit(replaceNode(part, row.id, resizedRow, options), effect);
}

export function applyTableResizeOp(
  part: OoxmlPart,
  op: TableResizeDocOp,
  options?: EditOptions
): TreeOpResult {
  if (op.op === 'setTableRowHeight') return applySetTableRowHeight(part, op, options);
  return applyColumnResize(part, op, options);
}
