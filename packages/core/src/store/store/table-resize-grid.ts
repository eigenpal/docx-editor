import { tableContentChildren } from '../package/content-control-nodes.ts';
import type { OoxmlElement, OoxmlTableCellNode } from '../package/ooxml-tree.ts';
import { tableHidesRows } from './tree-op-table-vmerge.ts';
import { readTwipsMeasure } from '../units.ts';
import { MIN_TABLE_COLUMN_WIDTH_TWIPS, NARROW_CELL_MIN_WIDTH_TWIPS } from './table-constraints.ts';
import type { EditableTableTopology } from './tree-op-table-topology.ts';
import type { TreeOpRejection } from './tree-op-types.ts';
import { isWmlElement, wmlAttributeValue, wmlChildNamed } from './tree-op-table-shared.ts';

function spanOf(cell: OoxmlTableCellNode): number {
  const properties = wmlChildNamed(cell, 'tcPr');
  const span = properties && wmlChildNamed(properties, 'gridSpan');
  if (!span) return 1;
  const value = wmlAttributeValue(span, 'val');
  return value && /^\d{1,4}$/.test(value) ? Number(value) : 0;
}

// A width edit can address the original w:tc (CT_Tc, ECMA-376 Part 1 §17.4.65)
// inside w:customXml (CT_CustomXmlCell, §17.5.1.4) or
// w:sdt / w:sdtContent (CT_SdtCell / CT_SdtContentCell, §§17.5.2.32 and 17.5.2.33)
// by id. Match layout's cell order without removing the wrapper or changing the
// direct-child topology used for structural edits.
export function pointerResizeTopology(topology: EditableTableTopology): EditableTableTopology {
  const rows = topology.rows.map((entry) => {
    const children = tableContentChildren(entry.row.children);
    if (children === entry.row.children) return entry;
    return {
      row: entry.row,
      cells: children.filter((child): child is OoxmlTableCellNode => child.kind === 'tableCell'),
    };
  });
  return { ...topology, rows };
}

function trailingColumns(properties: OoxmlElement): number {
  const after = wmlChildNamed(properties, 'gridAfter');
  if (!after) return 0;
  const value = wmlAttributeValue(after, 'val');
  return value && /^\d{1,4}$/.test(value) ? Number(value) : -1;
}

/** Resizing changes grid widths without adding or removing merged cells; spans stay valid. */
export function validateTableResizeGrid(
  topology: EditableTableTopology,
  allowTrailingGap = false
): TreeOpRejection | null {
  if (tableHidesRows(topology.table)) return 'row-hides-cell';
  if (!topology.grid || topology.gridColumns.length === 0) return 'unknown-grid-column';
  if (topology.rows.length === 0) return 'tree-invariant';
  for (const { row, cells } of topology.rows) {
    const properties = wmlChildNamed(row, 'trPr');
    if (properties && wmlChildNamed(properties, 'gridBefore')) return 'tree-invariant';
    // w:gridAfter (CT_DecimalNumber, §17.4.14) accounts for the exact remainder.
    // Only the pointer resize path also updates the corresponding preferred width.
    const after = properties ? trailingColumns(properties) : 0;
    if (after < 0 || (after && !allowTrailingGap) || !cells.length) return 'tree-invariant';
    let columns = 0;
    for (const cell of cells) {
      const properties = wmlChildNamed(cell, 'tcPr');
      if (properties && cell.children.some((c) => c !== properties && isWmlElement(c, 'tcPr')))
        return 'duplicate-property-container';
      // A vertical merge keeps its column interval in every row, so widths stay consistent.
      if (properties && wmlChildNamed(properties, 'hMerge')) return 'table-has-merge';
      const span = spanOf(cell);
      if (span < 1 || span > topology.gridColumns.length - columns) return 'tree-invariant';
      columns += span;
    }
    if (columns + after !== topology.gridColumns.length) return 'tree-invariant';
  }
  return null;
}

// w:gridCol (CT_TblGridCol, §17.4.16) is a piece of w:tblGrid (CT_TblGrid,
// §17.4.48). A cell with w:gridSpan (CT_DecimalNumber, §17.4.17) takes the
// sum of its pieces. A divider changes only cells that start or end there.
// Keep each piece positive. An already narrow cell can grow continuously,
// but may not shrink past the width of one handle or its smaller starting width.
export function tableResizeMinimums(topology: EditableTableTopology, widths: readonly number[]) {
  const limits = widths.map(() => ({ start: 1, end: 1 }));
  const offsets = [0];
  for (const width of widths) offsets.push(offsets.at(-1)! + width);
  for (const { cells } of topology.rows) {
    let start = 0;
    for (const cell of cells) {
      const end = start + spanOf(cell);
      const width = offsets[end]! - offsets[start]!;
      const minimum =
        width < MIN_TABLE_COLUMN_WIDTH_TWIPS
          ? Math.min(width, NARROW_CELL_MIN_WIDTH_TWIPS)
          : MIN_TABLE_COLUMN_WIDTH_TWIPS;
      const slack = width - minimum;
      const first = limits[start]!;
      const last = limits[end - 1]!;
      first.start = Math.max(first.start, widths[start]! - slack);
      last.end = Math.max(last.end, widths[end - 1]! - slack);
      start = end;
    }
  }
  return limits;
}

// Keep w:trPr (CT_TrPr, §17.4.81) / w:wAfter (CT_TblWidth, §17.4.85)
// aligned with w:gridAfter when a drag moves the last cell of a short row.
export function* resizedTrailingWidths(
  topology: EditableTableTopology,
  widths: ReadonlyMap<number, number>
): Generator<{ properties: OoxmlElement; width: number }> {
  for (const { row } of topology.rows) {
    const properties = wmlChildNamed(row, 'trPr');
    if (!properties) continue;
    const count = trailingColumns(properties);
    if (!count) continue;
    let before = 0;
    let width = 0;
    for (let i = topology.gridColumns.length - count; i < topology.gridColumns.length; i++) {
      const stored = readTwipsMeasure(wmlAttributeValue(topology.gridColumns[i]!, 'w'))!;
      before += stored;
      width += widths.get(i) ?? stored;
    }
    if (width !== before) yield { properties, width };
  }
}

/**
 * Write w:tcW (CT_TblWidth, ECMA-376 Part 1 §17.4.71) from all grid columns
 * covered by w:gridSpan (CT_DecimalNumber, §17.4.17), including unchanged ones.
 */
export function* resizedGridCells(
  topology: EditableTableTopology,
  widths: ReadonlyMap<number, number>
): Generator<{ cell: OoxmlTableCellNode; width: number }> {
  for (const { cells } of topology.rows) {
    let column = 0;
    for (const cell of cells) {
      const end = column + spanOf(cell);
      let affected = false;
      let width = 0;
      for (; column < end; column++) {
        affected ||= widths.has(column);
        width +=
          widths.get(column) ??
          readTwipsMeasure(wmlAttributeValue(topology.gridColumns[column]!, 'w'))!;
      }
      if (affected) yield { cell, width };
    }
  }
}
