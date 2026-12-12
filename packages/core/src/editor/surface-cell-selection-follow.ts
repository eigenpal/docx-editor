// A kept cell rectangle after an edit that moved its cells into another table.
//
// Rows that leave their table at its edge (`moveTableRowsOut`) keep their ids, so the cells
// and their paragraphs are the same nodes in another `w:tbl` (ECMA-376 Part 1, 17.4.37). A
// rectangle still naming the old table would refuse the next table command, so it takes the
// table that now holds its cells, and its row ordinals there. Read from the store: the layout
// of the new revision is not built yet when the commit installs the selection.

import { parentNodeOf } from '../store/package/ooxml-edit.ts';
import type { OoxmlNode, OoxmlPart } from '../store/package/ooxml-tree.ts';
import type { CellSelection } from '../layout/semantic-cell-selection.ts';
import { partOfNodeId } from './surface-scope.ts';

const isRow = (node: OoxmlNode): boolean => node.kind !== 'textValue' && node.localName === 'tr';

/**
 * `kept` itself while its first cell is still in its table. Otherwise the same cells in the
 * table that now holds them all, or `null` when they no longer share one table.
 */
export function followedCellSelection(
  kept: CellSelection,
  partOf: (nodeId: string) => OoxmlPart
): CellSelection | null {
  const first = kept.cellIds[0];
  if (first === undefined) return kept;
  const part = partOf(first);
  const tableOf = (cellId: string) => {
    const row = parentNodeOf(part, cellId);
    return row ? { row, table: parentNodeOf(part, row.id) } : null;
  };
  const home = tableOf(first);
  if (!home?.table) return null;
  if (home.table.id === kept.tableId) return kept;
  const rows = home.table.children.filter(isRow);
  const ordinals: number[] = [];
  for (const cellId of kept.cellIds) {
    const found = tableOf(cellId);
    if (found?.table?.id !== home.table.id) return null;
    ordinals.push(rows.findIndex((row) => row.id === found.row.id));
  }
  if (ordinals.some((ordinal) => ordinal < 0)) return null;
  return {
    ...kept,
    tableId: home.table.id,
    rows: { from: Math.min(...ordinals), to: Math.max(...ordinals) },
  };
}

/** `followedCellSelection`, reading each cell from the session part that holds it. */
export function followedCellSelectionIn(
  session: Parameters<typeof partOfNodeId>[0],
  kept: CellSelection
): CellSelection | null {
  return followedCellSelection(kept, (nodeId) => partOfNodeId(session, nodeId) ?? session.part());
}
