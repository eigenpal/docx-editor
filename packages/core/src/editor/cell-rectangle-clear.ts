// What a gesture over a cell rectangle clears (table cells, `w:tc`, CT_Tc, ECMA-376 Part 1,
// 17.4.65).
//
// Delete clears every selected cell. Typing, a composition, or Enter replaces only the FIRST
// selected cell in document order, whichever end the selection was dragged from, and leaves the
// other cells as they are. A cleared cell keeps one paragraph: in editing mode its other own
// paragraphs join into the first one, so the cell holds one empty paragraph (the first
// paragraph's properties stay). Suggesting strikes the text and joins nothing.

import {
  findNode,
  type OoxmlNode,
  type OoxmlPart,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import {
  paragraphTextFromLayout,
  paragraphsInCells,
  type SemanticLayout,
  type SemanticPosition,
} from '@docx-editor.dev/core/layout';
import { withPositionalTabs } from '../store/store/positional-tab-deletion.ts';
import { joinClearedParagraphs } from '../store/store/paragraph-join-intent.ts';
import type { CellGridPlace } from '../layout/semantic-cell-selection.ts';

/** One cell of a rectangle that a paste fills. */
export interface CellLanding extends CellGridPlace {
  readonly landing: SemanticPosition;
}

/** The cell's own paragraph ids when every block it holds is a paragraph, else null. */
function onlyParagraphChildren(part: OoxmlPart, cellId: string): string[] | null {
  const cell = findNode(part, cellId);
  if (!cell || cell.kind !== 'tableCell') return null;
  const ids: string[] = [];
  for (const child of cell.children as readonly OoxmlNode[]) {
    if (child.kind === 'paragraph') ids.push(child.id);
    else if (child.kind === 'generic' && child.localName === 'tcPr') continue;
    else return null;
  }
  return ids;
}

/** The first selected cell that holds a paragraph, as a one-cell list; all cells when none. */
export function firstCellOf(layout: SemanticLayout, cellIds: readonly string[]): string[] {
  const first = cellIds.find((id) => paragraphsInCells(layout, [id]).length > 0);
  return first === undefined ? [...cellIds] : [first];
}

/**
 * The ops that clear `cellIds`: each paragraph's text, and, when `join` is set, the joins that
 * leave each cell with one paragraph. A cell that holds a nested table or another block next to
 * its paragraphs keeps its paragraphs (only their text goes), so no join crosses a block.
 */
export function cellRectangleClearOps(
  layout: SemanticLayout,
  partOf: (nodeId: string) => OoxmlPart,
  cellIds: readonly string[],
  join: boolean
): TreeDocOp[] {
  const ops: TreeDocOp[] = [];
  for (const cellId of cellIds) {
    for (const paragraphId of paragraphsInCells(layout, [cellId])) {
      const length = paragraphTextFromLayout(layout, paragraphId).length;
      const text: TreeDocOp[] =
        length > 0 ? [{ op: 'deleteText', paragraphId, start: 0, end: length }] : [];
      const piece = { paragraphId, start: 0, end: length, takesStart: true, takesEnd: true };
      ops.push(...withPositionalTabs(partOf(paragraphId), piece, text));
    }
    const own = join ? onlyParagraphChildren(partOf(cellId), cellId) : null;
    for (const secondId of own?.slice(1) ?? []) {
      ops.push(joinClearedParagraphs(own![0]!, secondId));
    }
  }
  return ops;
}
