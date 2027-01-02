// An unsupported grid may still be displayed. It must not grant an edit.
import { MAX_CONTENT_CONTROL_NESTING } from '../package/content-control-nodes.ts';
import type { OoxmlElement } from '../package/ooxml-tree.ts';
import { isTableWrapper } from './revision-table-children.ts';
import { healedRow } from './tree-op-table-heal.ts';
import type { EditableTableTopology } from './tree-op-table-topology.ts';
import { rowGrid, subtreeHolds, wrapsGridProperty } from './tree-op-table-vmerge.ts';
import { gridCountValue, MAX_TABLE_COLUMNS } from './table-constraints.ts';
import type { MergeableTable } from './tree-op-table-cell-shape.ts';
import { isWmlElement, wmlAttributeValue, wmlChildNamed } from './tree-op-table-shared.ts';

// Read w:tr and w:tc (CT_Row, CT_Tc, §§17.4.78, 17.4.65) through
// w:customXml (CT_CustomXmlRow, CT_CustomXmlCell, §§17.5.1.5, 17.5.1.4)
// and w:sdt (CT_SdtRow, CT_SdtCell, §§17.5.2.30, 17.5.2.32). Check
// siblings of w:sdtContent too. A compatibility branch can hide another
// row or cell there. Stop at each item so nested tables keep their own grid.
function sourceOrder(
  parent: OoxmlElement,
  axis: 'row' | 'cell',
  accept: (item: OoxmlElement) => boolean,
  columns: boolean,
  depth = 0
): boolean {
  if (depth > 2 * MAX_CONTENT_CONTROL_NESTING) return false;
  const kind = axis === 'row' ? 'tableRow' : 'tableCell';
  for (const child of parent.children) {
    if (child.kind === kind) {
      if (!accept(child)) return false;
    } else if (isTableWrapper(child)) {
      // A w:sdt has at most one w:sdtContent (CT_SdtContentRow,
      // CT_SdtContentCell, §§17.5.2.35, 17.5.2.33). Flattening a
      // malformed control for display cannot establish a column.
      if (columns && child.localName === 'sdt' && child.kind !== 'contentControl') return false;
      if (!sourceOrder(child, axis, accept, columns, depth + 1)) return false;
    } else if (subtreeHolds(child, axis) || (columns && wrapsGridProperty(child))) return false;
  }
  return true;
}

type Rows = EditableTableTopology['rows'];

/** Row deletion needs row order only. Column ranges also need every original cell. */
export function sameRowOrder(table: OoxmlElement, rows: Rows, includeCells = false): boolean {
  let index = 0;
  const match = sourceOrder(
    table,
    'row',
    (row) => {
      const entry = rows[index++];
      if (entry?.row.id !== row.id) return false;
      if (!includeCells) return true;
      if (healedRow(row) !== row) return false;
      let column = 0;
      return (
        sourceOrder(row, 'cell', (cell) => entry.cells[column++] === cell, true) &&
        column === entry.cells.length
      );
    },
    includeCells
  );
  return match && index === rows.length;
}

// Only an omitted property takes the default. A missing or malformed
// w:val, a duplicate, or a clamped value cannot locate a permission.
function count(properties: OoxmlElement | undefined, name: string, minimum: number) {
  let result: number | undefined;
  for (const property of properties?.children ?? []) {
    if (!isWmlElement(property, name)) continue;
    if (result !== undefined) return null;
    const value = gridCountValue(wmlAttributeValue(property, 'val'));
    if (value === null || value < minimum || value > MAX_TABLE_COLUMNS) return null;
    result = value;
  }
  return result ?? minimum;
}

// A bare w:vMerge means continue (CT_VMerge, ST_Merge, §§17.4.84, 17.18.57).
function validMerge(properties: OoxmlElement | undefined) {
  let seen = false;
  for (const property of properties?.children ?? []) {
    if (!isWmlElement(property, 'vMerge')) continue;
    const value = wmlAttributeValue(property, 'val');
    if (seen || (value !== undefined && value !== 'restart' && value !== 'continue')) return false;
    seen = true;
  }
  return true;
}

// w:trPr and w:tcPr (CT_TrPr and CT_TcPr, ECMA-376 Part 1 §§17.4.81,
// 17.4.69) must describe the same cells as the table index. A structural
// command can repair repeated containers. Reading a grant cannot do so.
export function validRangeGrid(
  source: OoxmlElement,
  grid: MergeableTable,
  purpose: 'bookmark' | 'permission'
): boolean {
  const { table, gridColumns, rows } = grid.topology;
  if (source !== table && !sameRowOrder(source, rows, true)) return false;
  if (
    source.children.some(wrapsGridProperty) ||
    grid.topology.grid?.children.some(wrapsGridProperty)
  )
    return false;
  for (const { row, cells } of rows) {
    if (rowGrid(row).cellEnd === null) return false;
    const properties = wmlChildNamed(row, 'trPr');
    const before = count(properties, 'gridBefore', 0);
    const after = count(properties, 'gridAfter', 0);
    if (before === null || after === null) return false;
    // An omitted w:tblGrid (CT_TblGrid, §17.4.48) takes its width from the
    // cells. Only bookmarks may rely on inferred leading columns. A skip
    // beyond a declared grid is ignored (w:gridBefore, CT_DecimalNumber, §17.4.15).
    if (before > gridColumns.length && (grid.topology.grid || purpose === 'permission'))
      return false;
    let column = before;
    for (const cell of cells) {
      const props = wmlChildNamed(cell, 'tcPr');
      const width = count(props, 'gridSpan', 1);
      const entry = grid.index.byId.get(cell.id);
      if (width === null || !validMerge(props) || !entry || entry.startCol !== column) return false;
      column += width;
      if (entry.endCol !== column - 1) return false;
    }
    if (column + after > MAX_TABLE_COLUMNS) return false;
  }
  return true;
}
