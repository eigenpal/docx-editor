import { parentNodeOf } from '@docx-editor.dev/core/store';
import type { SemanticLayout, SemanticPosition } from '@docx-editor.dev/core/layout';
import { partOfNodeId } from './surface-scope.ts';
import { paragraphLinesFor } from '../layout/paragraph-lines.ts';
import { cellAddressAt, cellSelectionBetween } from '../layout/semantic-cell-selection.ts';

/**
 * Selecting to the end of the final visual line of a `w:p` (CT_P, ECMA-376 Part 1 §17.3.1.22)
 * includes its paragraph mark. The start of the next sibling paragraph stands for the end of
 * that mark. The last paragraph of a `w:tc` (CT_Tc, §17.4.65) has no such sibling, so the
 * selection takes the whole cell. Neither case crosses into a table, and a next sibling with no
 * laid-out lines (hidden or merged by a hidden mark) keeps the selection before the mark.
 */
export function lineEndSelection(
  session: Parameters<typeof partOfNodeId>[0],
  layout: SemanticLayout,
  anchor: SemanticPosition,
  end: SemanticPosition,
  textOf: (id: string) => string
) {
  if (end.offset !== textOf(end.paragraphId).length) return null;
  const part = partOfNodeId(session, end.paragraphId);
  if (!part) return null;
  const parent = parentNodeOf(part, end.paragraphId);
  if (!parent) return null;
  const index = parent.children.findIndex((child) => child.id === end.paragraphId);
  const next = parent.children[index + 1];
  if (next?.kind === 'paragraph' && paragraphLinesFor(layout, next.id)?.length) {
    return { kind: 'text' as const, head: { paragraphId: next.id, offset: 0 } };
  }
  if (next || parent.kind !== 'tableCell') return null;
  const cell = cellAddressAt(layout, end.paragraphId);
  if (!cell || cellAddressAt(layout, anchor.paragraphId)?.cellId !== cell.cellId) return null;
  const cells = cellSelectionBetween(layout, cell, cell);
  return cells ? { kind: 'cells' as const, cells } : null;
}
