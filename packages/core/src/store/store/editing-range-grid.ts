// An unsupported grid may still be displayed. It must not grant an edit.
import { findNode } from '../package/ooxml-edit.ts';
import type { OoxmlElement, OoxmlPart } from '../package/ooxml-tree.ts';
import { gridCountValue, MAX_TABLE_COLUMNS } from './table-constraints.ts';
import type { MergeableTable } from './tree-op-table-cell-shape.ts';
import { isWmlElement, wmlAttributeValue, wmlChildNamed } from './tree-op-table-shared.ts';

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
export function validPermissionGrid(part: OoxmlPart, grid: MergeableTable): boolean {
  const { table, gridColumns, rows } = grid.topology;
  if (findNode(part, table.id) !== table) return false;
  for (const { row, cells } of rows) {
    const properties = wmlChildNamed(row, 'trPr');
    const before = count(properties, 'gridBefore', 0);
    const after = count(properties, 'gridAfter', 0);
    // A skip beyond the declared w:tblGrid is ignored (§17.4.15).
    // Do not infer the affected columns from a contradictory row.
    if (before === null || after === null || before > gridColumns.length) return false;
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
