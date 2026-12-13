// Reuse table layout's conditional-style selection for font writes.
import type { FormattingRevisionAuthorFilter } from '../store/store/formattable-runs.ts';
import { parentNodeOf } from '../store/package/ooxml-edit.ts';
import type { OoxmlNode, OoxmlPart } from '../store/package/ooxml-tree.ts';
import type { RevisionAuthorFilter, RevisionDisplayMode } from './revision-projection.ts';
import { healedRow } from '../store/store/tree-op-table-heal.ts';
import { wmlChildNamed } from '../store/store/tree-op-table-shared.ts';
import { planTableFormatting, tableStyleOfProperties } from './table-formatting-plan.ts';
import { planTableRow, visitRowCellStyles, withTableRowReuseFor } from './table-structure-rows.ts';
import {
  EMPTY_TABLE_CELL_STYLE_FORMATTING,
  tableStyleAffectsCells,
  type StyleCascadeTable,
  type TableCellStyleFormatting,
} from './style-cascade.ts';

const filters = new WeakMap<FormattingRevisionAuthorFilter, RevisionAuthorFilter>();
let filterId = 0;
function layoutFilter(
  filter: FormattingRevisionAuthorFilter | undefined
): RevisionAuthorFilter | undefined {
  if (!filter) return undefined;
  let resolved = filters.get(filter);
  if (!resolved) {
    resolved = { ...filter, cacheKey: `formatting-${++filterId}` };
    filters.set(filter, resolved);
  }
  return resolved;
}

export function createFormattingCellStyles(cascade: StyleCascadeTable) {
  // Keyed by the table's `w:tblPr`, which survives edits, so only the latest table revision
  // keeps a map. Keyed by the table node, every revision the undo history holds kept one.
  const tables = new WeakMap<
    OoxmlNode,
    {
      table: OoxmlNode;
      mode: RevisionDisplayMode;
      filter: RevisionAuthorFilter | undefined;
      cells: ReadonlyMap<string, TableCellStyleFormatting>;
    }
  >();
  return (
    part: OoxmlPart,
    paragraph: OoxmlNode,
    mode: RevisionDisplayMode,
    filter?: FormattingRevisionAuthorFilter
  ) => {
    const viewFilter = layoutFilter(filter);
    let owner = parentNodeOf(part, paragraph.id);
    let cellId: string | undefined;
    // The canonical parser bounds depth. Stop at a table so nested cells use their own style.
    while (owner && owner.kind !== 'table') {
      if (owner.localName === 'txbxContent') return undefined;
      if (owner.kind === 'tableCell') cellId = owner.id;
      owner = parentNodeOf(part, owner.id);
    }
    if (!owner || !cellId) return undefined;
    const table = owner;
    const key =
      table.kind === 'table'
        ? (table.children.find((child) => child.localName === 'tblPr') ?? table)
        : table;
    let indexed = tables.get(key);
    if (
      !indexed ||
      indexed.table !== table ||
      indexed.mode !== mode ||
      indexed.filter !== viewFilter
    ) {
      // When w:tblStyle (CT_String, ECMA-376 Part 1 §17.4.62) supplies no
      // cell formatting, only the visibility of this w:tr (CT_Row, §17.4.78)
      // matters. Keep empty cell formatting distinct from an omitted row:
      // the default paragraph style can yield inside an unstyled cell.
      const row = parentNodeOf(part, cellId);
      if (
        row?.kind === 'tableRow' &&
        parentNodeOf(part, row.id) === table &&
        !tableStyleAffectsCells(tableStyleOfProperties(wmlChildNamed(table, 'tblPr'), cascade))
      ) {
        const plan = withTableRowReuseFor(table.children.length, () =>
          planTableRow(healedRow(row), mode, viewFilter)
        );
        return plan ? EMPTY_TABLE_CELL_STYLE_FORMATTING : undefined;
      }
      const cells = new Map<string, TableCellStyleFormatting>();
      // w:cs and w:rtl (CT_OnOff, ECMA-376 Part 1 §17.3.2.7 and §17.3.2.30)
      // inherit cell formatting. A caret query must not displace the border
      // grid of the previous edit by laying out the table at a dummy width.
      const grid = withTableRowReuseFor(table.children.length, () =>
        planTableFormatting(table, cascade, mode, viewFilter)
      );
      const add = (cell: OoxmlNode, style: TableCellStyleFormatting) => {
        cells.set(cell.id, style);
      };
      for (let row = 0; row < grid.plans.length; row++) visitRowCellStyles(grid, row, add);
      indexed = { table, mode, filter: viewFilter, cells };
      tables.set(key, indexed);
    }
    return indexed.cells.get(cellId);
  };
}
