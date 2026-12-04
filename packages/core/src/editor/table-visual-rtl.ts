// Right-to-left tables: whether a table lays out visually reversed, and the border edge a
// visual left or right names in it.

import { tableInteractionIndex } from '../layout/semantic-table-interaction.ts';
import type { SemanticLayout } from '../layout/semantic-records.ts';
import type { TableBorderEdgeTarget } from '../store/store/tree-op-types.ts';

export function isVisualRtlTable(layout: SemanticLayout, tableId: string): boolean {
  return tableInteractionIndex(layout).occurrences.some(
    (occ) =>
      occ.table.tableId === tableId &&
      occ.row.cells.some((cell) => cell.logicalGridColumn !== undefined)
  );
}

export function visualBorderTarget(
  target: TableBorderEdgeTarget,
  rtl: boolean
): TableBorderEdgeTarget {
  return rtl ? (target === 'left' ? 'right' : target === 'right' ? 'left' : target) : target;
}
