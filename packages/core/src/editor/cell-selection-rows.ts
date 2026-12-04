// Whether a cell selection holds whole table rows, and where a table pasted over them goes.
//
// A pasted table lands as rows above the first selected row only when the selection holds
// every cell of its rows (`tr`, ECMA-376 Part 1 §17.4.78; `tc`, §17.4.65): the selection that
// Select row and Select table make. A smaller rectangle keeps the cell paste lanes.

import type { CellSelection } from '@docx-editor.dev/core/layout';
import type { OoxmlNode, OoxmlPart } from '@docx-editor.dev/core/store';
import { findNode } from '../store/package/ooxml-edit.ts';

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
