// Whether a cell selection holds whole table rows, and where a table pasted over them goes.
//
// A pasted table lands as rows above the first selected row only when the selection holds
// every cell of its rows (`tr`, ECMA-376 Part 1 §17.4.78; `tc`, §17.4.65) and was selected as
// rows (`CellSelection.selectedAsRows`): the selection that Select row and Select table make.
// Other rectangles keep the cell paste lanes.
//
// Copied whole rows pasted at a caret in a cell go above the caret's row (`caretRowsTarget`).
// A cut of whole rows removes them, as Delete row does (`surface-cut-rows.ts`).

import type { CellSelection } from '@docx-editor.dev/core/layout';
import type { OoxmlNode, OoxmlPart } from '@docx-editor.dev/core/store';
import { isTableWrapper } from '../store/store/revision-table-children.ts';
import { readTableContentTopology } from '../store/store/tree-op-table-topology.ts';
import {
  tableHidesStructure,
  verticalMergeContinuationCells,
} from '../store/store/tree-op-table-vmerge.ts';
import type { FragmentRows } from './clipboard-fragment-codec.ts';

/** The table and row that a table pasted over the selection goes above, and the caret. */
export interface SelectedRowsTarget {
  readonly tableId: string;
  /** The first selected row: the pasted rows go above it. */
  readonly rowId: string;
  /** The start of the first selected row's first paragraph, where the caret goes. */
  readonly caretParagraphId: string;
}

function firstParagraph(node: OoxmlNode): string | undefined {
  if (node.kind === 'paragraph') return node.id;
  if (node.kind === 'textValue') return undefined;
  for (const child of node.children) {
    const found = firstParagraph(child);
    if (found) return found;
  }
  return undefined;
}

// Read the cells in page order. Copy can preserve a wrapped row, but
// structural edits need a direct insertion point in w:tbl (CT_Tbl, §17.4.37).
function clipboardTable(part: OoxmlPart, tableId: string) {
  const read = readTableContentTopology(part.root, tableId);
  return read.ok && !tableHidesStructure(read.topology) ? read : null;
}

/** The rows target of `cells`, or null when the selection does not hold whole rows. */
export function selectedRowsTarget(
  part: OoxmlPart,
  cells: CellSelection,
  purpose: 'edit' | 'copy' = 'edit'
): SelectedRowsTarget | null {
  const target = selectedRowsPasteTarget(part, cells, purpose);
  return typeof target === 'string' ? null : target;
}

/** Preserve the refusal when the clipboard requests insertion instead of a cell fill. */
export function selectedRowsPasteTarget(
  part: OoxmlPart,
  cells: CellSelection,
  purpose: 'edit' | 'copy' = 'edit'
): SelectedRowsTarget | string {
  // w:sdt and w:customXml can wrap a cell (CT_SdtCell, CT_CustomXmlCell,
  // ECMA-376 Part 1 §§17.5.2.32, 17.5.1.4). A partial cut must never
  // become a row deletion because an unselected cell has a wrapper.
  const read = clipboardTable(part, cells.tableId);
  if (!read) return ROWS_UNAVAILABLE_REASON;
  if (purpose === 'edit' && read.wrapped === 'rows') return ROWS_IN_CONTROL_REASON;
  const { rows } = read.topology;
  const selected = new Set(cells.cellIds);
  let first: OoxmlNode | undefined;
  for (const { row, cells: members } of rows) {
    if (!members.some((cell) => selected.has(cell.id))) continue;
    first ??= row;
    // The selection includes the cells of a vertical merge (§17.4.84, CT_VMerge).
    // An unselected w:vMerge marker does not make its cell part of the cut.
    for (const cell of members) if (!selected.delete(cell.id)) return ROWS_UNAVAILABLE_REASON;
  }
  if (!first || selected.size !== 0) return ROWS_UNAVAILABLE_REASON;
  const caretParagraphId = firstParagraph(first);
  if (!caretParagraphId) return ROWS_UNAVAILABLE_REASON;
  return { tableId: cells.tableId, rowId: first.id, caretParagraphId };
}

/**
 * What a copy of `cells` holds: whole rows with their row ends when the cells were selected as
 * rows, every cell of whole rows when they were dragged across, and cells otherwise.
 */
export function rowsOfCellCopy(part: OoxmlPart, cells: CellSelection): FragmentRows {
  if (selectedRowsTarget(part, cells, 'copy') === null) return 'cells';
  return cells.selectedAsRows === true ? 'rows' : 'row-cells';
}

/** Report a row wrapper only when we can identify one. */
const ROWS_UNAVAILABLE_REASON = 'rows cannot be pasted at this selection';
const ROWS_IN_CONTROL_REASON =
  'rows cannot be pasted into a table whose rows are inside a content control or custom XML';

/**
 * The rows target of a caret in a table cell: copied whole rows (`tr`, `CT_Row`, Part 1, 17.4.78)
 * go above the caret's row, in the same table (`tbl`, `CT_Tbl`, 17.4.37), and keep their own
 * cell properties (`tcPr`, `CT_TcPr`, 17.4.69), such as the cell fill (`shd`, `CT_Shd`, 17.4.32).
 * When a vertical merge (`vMerge`, 17.4.84) runs into the caret's row from above, the rows go
 * above the first row of that merge, so the merge stays whole. The caret stays where it is.
 * Null outside a table cell and in a text box inside a cell. With w:sdt
 * (CT_SdtRow, §17.5.2.30) or w:customXml (CT_CustomXmlRow, §17.5.1.5)
 * around a row, there is no direct insertion point for the pasted rows.
 */
export function caretRowsTarget(
  part: OoxmlPart,
  paragraphId: string
): SelectedRowsTarget | string | null {
  const path = pathTo(part.root, paragraphId);
  if (!path) return null;
  // The nearest cell: a nested table's cell before the cell that holds that table.
  let cellAt = -1;
  for (let at = path.length - 2; at >= 0; at -= 1) {
    const node = path[at]!;
    if (node.kind === 'tableCell') {
      cellAt = at;
      break;
    }
    // A paragraph of a text box sits inside a run of a cell paragraph.
    if (node.kind === 'run' || node.kind === 'paragraph') return null;
  }
  if (cellAt < 2) return null;
  let parent = cellAt - 1;
  while (parent > 0 && isTableWrapper(path[parent]!)) parent -= 1;
  const row = path[parent];
  const table = path[parent - 1];
  if (row?.kind !== 'tableRow' || table?.kind !== 'table') {
    return table && isTableWrapper(table) ? ROWS_IN_CONTROL_REASON : ROWS_UNAVAILABLE_REASON;
  }
  const read = clipboardTable(part, table.id);
  if (!read) return ROWS_UNAVAILABLE_REASON;
  if (read.wrapped === 'rows') return ROWS_IN_CONTROL_REASON;
  const target = read.topology;
  const { rows } = target;
  let rowAt = rows.findIndex((entry) => entry.row.id === row.id);
  if (rowAt < 0) return ROWS_UNAVAILABLE_REASON;
  while (
    rowAt > 0 &&
    target.hasMerge &&
    verticalMergeContinuationCells(target, rowAt, 'above').size > 0
  )
    rowAt -= 1;
  return { tableId: table.id, rowId: rows[rowAt]!.row.id, caretParagraphId: paragraphId };
}

/** The nodes from `root` down to the node `id`, both included, or null. */
function pathTo(root: OoxmlNode, id: string): OoxmlNode[] | null {
  if (root.id === id) return [root];
  if (root.kind === 'textValue') return null;
  for (const child of root.children) {
    const below = pathTo(child, id);
    if (below) return [root, ...below];
  }
  return null;
}
