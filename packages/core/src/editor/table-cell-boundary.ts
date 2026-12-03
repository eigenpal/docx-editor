// Whether two paragraphs sit on different sides of a table cell boundary.
//
// A table cell (`w:tc`, CT_Tc, ECMA-376 Part 1, 17.4.65) is a container of block content
// inside a row (`w:tr`, 17.4.78) of a table (`w:tbl`, 17.4.37). A paragraph mark at a cell
// edge has no neighbour to join in the next or previous cell, or outside the table. So
// Backspace at the start of a cell, or at the start of the paragraph right after a table,
// does nothing: it neither joins nor moves the caret.

import { parentNodeOf, type OoxmlPart } from '@docx-editor.dev/core/store';
import { partOfNodeId } from './surface-scope.ts';

type SessionParts = Parameters<typeof partOfNodeId>[0];

/** The id of the nearest table cell that holds `nodeId`, or null outside every table. */
function enclosingCellId(part: OoxmlPart, nodeId: string): string | null {
  for (let node = parentNodeOf(part, nodeId); node; node = parentNodeOf(part, node.id)) {
    if (node.kind === 'tableCell') return node.id;
  }
  return null;
}

/**
 * True when `firstId` and `secondId` are not in the same innermost table cell: one is in a
 * cell and the other is not, or each is in a different cell (a nested table counts as its
 * own cells). Paragraphs in different parts are compared in their own parts.
 */
export function crossesTableCellBoundary(
  session: SessionParts,
  firstId: string,
  secondId: string
): boolean {
  const cellOf = (id: string) => enclosingCellId(partOfNodeId(session, id) ?? session.part(), id);
  return cellOf(firstId) !== cellOf(secondId);
}
