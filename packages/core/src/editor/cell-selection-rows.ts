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
import { findNode } from '../store/package/ooxml-edit.ts';
import type { FragmentRows } from './clipboard-fragment-codec.ts';

/** The table and row that a table pasted over the selection goes above, and the caret. */
export interface SelectedRowsTarget {
  readonly tableId: string;
  /** The first selected row: the pasted rows go above it. */
  readonly rowId: string;
  /** The start of the first selected row's first paragraph, where the caret goes. */
  readonly caretParagraphId: string;
}

const childNamed = (node: OoxmlNode, localName: string): OoxmlNode | undefined =>
  node.kind === 'textValue'
    ? undefined
    : node.children.find((child) => child.kind !== 'textValue' && child.localName === localName);

/** A cell that continues a vertical merge (`vMerge` without `restart`, §17.4.84). */
function continuesMerge(cell: OoxmlNode): boolean {
  const tcPr = childNamed(cell, 'tcPr');
  const vMerge = tcPr && childNamed(tcPr, 'vMerge');
  if (!vMerge || vMerge.kind === 'textValue') return false;
  const val = vMerge.attributes.find((attribute) => attribute.localName === 'val')?.value;
  return val !== 'restart';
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

/** The rows target of `cells`, or null when the selection does not hold whole rows. */
export function selectedRowsTarget(
  part: OoxmlPart,
  cells: CellSelection
): SelectedRowsTarget | null {
  const table = findNode(part, cells.tableId);
  if (!table || table.kind !== 'table') return null;
  // Rows inside a content control have no plain row order to address.
  if (table.children.some((child) => child.kind === 'contentControl')) return null;
  // The rows come from the selected cell ids, not from the layout's row numbers, which can
  // differ from the document's rows (a row the layout does not paint).
  const selected = new Set(cells.cellIds);
  const rows = table.children.filter(
    (row) => row.kind === 'tableRow' && row.children.some((cell) => selected.has(cell.id))
  );
  for (const row of rows) {
    for (const cell of row.children) {
      if (cell.kind !== 'tableCell') continue;
      if (!selected.has(cell.id) && !continuesMerge(cell)) return null;
    }
  }
  const first = rows[0];
  const caretParagraphId = first && firstParagraph(first);
  if (!first || !caretParagraphId) return null;
  return { tableId: table.id, rowId: first.id, caretParagraphId };
}

/**
 * What a copy of `cells` holds: whole rows with their row ends when the cells were selected as
 * rows, every cell of whole rows when they were dragged across, and cells otherwise.
 */
export function rowsOfCellCopy(part: OoxmlPart, cells: CellSelection): FragmentRows {
  if (selectedRowsTarget(part, cells) === null) return 'cells';
  return cells.selectedAsRows === true ? 'rows' : 'row-cells';
}

/** Why copied rows cannot go into the table at the caret: its rows sit in a content control. */
export const ROWS_IN_CONTROL_REASON =
  'rows cannot be pasted into a table whose rows are inside a content control';

/**
 * The rows target of a caret in a table cell: copied whole rows (`tr`, `CT_Row`, Part 1, 17.4.78)
 * go above the caret's row, in the same table (`tbl`, `CT_Tbl`, 17.4.37), and keep their own
 * cell properties (`tcPr`, `CT_TcPr`, 17.4.69), such as the cell fill (`shd`, `CT_Shd`, 17.4.32).
 * When a vertical merge (`vMerge`, 17.4.84) runs into the caret's row from above, the rows go
 * above the first row of that merge, so the merge stays whole. The caret stays where it is.
 * Null outside a table cell and in a text box inside a cell. A table whose rows a content
 * control (`sdt`, 17.5.2) wraps has no plain row order: that answers `rows-in-control`, and the
 * paste refuses instead of nesting a table.
 */
export function caretRowsTarget(
  part: OoxmlPart,
  paragraphId: string
): SelectedRowsTarget | 'rows-in-control' | null {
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
  const row = path[cellAt - 1];
  const table = path[cellAt - 2];
  if (row?.kind !== 'tableRow' || table?.kind !== 'table') return 'rows-in-control';
  if (table.children.some((child) => child.kind === 'contentControl')) return 'rows-in-control';
  const rows = table.children.filter((child) => child.kind === 'tableRow');
  let rowAt = rows.findIndex((candidate) => candidate.id === row.id);
  while (rowAt > 0 && rowContinuesMerge(rows[rowAt]!)) rowAt -= 1;
  return { tableId: table.id, rowId: rows[rowAt]!.id, caretParagraphId: paragraphId };
}

const rowContinuesMerge = (row: OoxmlNode): boolean =>
  row.kind !== 'textValue' &&
  row.children.some((cell) => cell.kind === 'tableCell' && continuesMerge(cell));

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
