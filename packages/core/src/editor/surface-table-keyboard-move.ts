// Moving a whole table with the keyboard, past one paragraph or table at a time.
//
// A table (`w:tbl`, `CT_Tbl`, ECMA-376 §17.4.37) steps among the paragraphs and tables of its
// story (`surface-table-move-gaps.ts`): it enters a block-level content control (`w:sdt`,
// §17.5.2.29) and stops between its paragraphs, and it leaves the control at its edge. A step
// that would pass locked content is refused with a reason. Two keyboard paths reach the move:
// Up or Down on the focused select handle, and the row-move chord while the whole table is
// selected. Each move is one `moveTable` op, so it is one undo step, and the table keeps its
// node ids.

import type { CellSelection } from '../layout/semantic-cell-selection.ts';
import { cellAddressAt, wholeTableCellSelection } from '../layout/semantic-cell-selection.ts';
import type { SemanticSelection } from '../layout/semantic-interaction.ts';
import type { BlockFragmentRecord, SemanticLayout } from '../layout/semantic-records.ts';
import type { OoxmlPart } from '../store/package/ooxml-tree.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import { partOfTableIn } from './surface-table-story.ts';
import { moveTablePlan } from './surface-table-drag.ts';
import { TABLE_MOVE_LOCKED_REFUSAL, tableStepTarget } from './surface-table-move-gaps.ts';
import type { TableCommandPlan } from './table-command-plan.ts';
import { moveCellsOfRange } from './table-move-plan.ts';
import { applyForKey, type ReportTableKeyRefusal } from './surface-table-tab.ts';

/** The refusal of an up step from the top of the story. */
export const TABLE_MOVE_AT_TOP = 'the table is already at the top';
/** The refusal of a down step that would leave the table last: a paragraph must follow it. */
export const TABLE_MOVE_AT_BOTTOM =
  'the table is already at the bottom; a paragraph must stay after it';

/**
 * The plan of one keyboard step of `tableId`. A step past locked content and a step past the
 * edge of the story are refused plans, so the key reports why the table stays. A story ends
 * with a paragraph (`CT_Body` and `CT_Tc` content end with `w:p`, ECMA-376 §17.2.2, §17.4.65),
 * so the last stop of a table is before that paragraph.
 */
export function tableStepPlan(
  part: OoxmlPart,
  tableId: string,
  direction: 'up' | 'down'
): TableCommandPlan {
  const before = tableStepTarget(part, tableId, direction);
  if (before === 'locked') {
    return { ok: false, code: 'locked', reason: TABLE_MOVE_LOCKED_REFUSAL };
  }
  if (before === null) {
    return {
      ok: false,
      code: 'invalidArgs',
      reason: direction === 'up' ? TABLE_MOVE_AT_TOP : TABLE_MOVE_AT_BOTTOM,
    };
  }
  return moveTablePlan(tableId, before);
}

/**
 * The table whose every cell the selection covers, or null: a cell selection over the whole
 * table, or a text range from its first cell to its last, which undo leaves in place of one.
 */
export function wholeSelectedTable(
  layout: SemanticLayout,
  cells: CellSelection | null,
  selection?: SemanticSelection
): string | null {
  let tableId: string;
  let cellIds: readonly string[];
  if (cells) {
    tableId = cells.tableId;
    cellIds = cells.cellIds;
  } else {
    // Only a range across cells: a caret or a range in one cell keeps moving rows.
    const head = selection && cellAddressAt(layout, selection.head.paragraphId);
    const anchor = selection && cellAddressAt(layout, selection.anchor.paragraphId);
    if (!selection || !head || !anchor || anchor.cellId === head.cellId) return null;
    tableId = head.tableId;
    cellIds = moveCellsOfRange(layout, selection, tableId, [head.cellId]);
  }
  const whole = wholeTableCellSelection(layout, tableId);
  if (!whole || whole.cellIds.length !== cellIds.length) return null;
  const selected = new Set(cellIds);
  return whole.cellIds.every((id) => selected.has(id)) ? tableId : null;
}

/**
 * Whether `tableId` is a positioned table. It moves by its anchor properties, which the editor
 * does not edit, so the keyboard leaves it in place, as a drag does.
 */
export function isFloatingTable(layout: SemanticLayout, tableId: string): boolean {
  const visit = (blocks: readonly BlockFragmentRecord[]): boolean =>
    blocks.some(
      (block) =>
        block.kind === 'table' &&
        (block.tableId === tableId
          ? block.floatingWrap !== undefined
          : block.rows.some((row) => row.cells.some((cell) => visit(cell.blocks))))
    );
  return layout.pages.some(
    (page) =>
      visit(page.fragments) ||
      [page.header, page.footer].some((story) => (story ? visit(story.fragments) : false))
  );
}

/**
 * The row-move chord while the whole table is selected moves the table one step. Answers
 * whether the key was taken: at the edge of the story it is taken, nothing moves, and the
 * refusal says why.
 */
export function moveWholeTableByKey(
  surface: PaginatedSurface,
  direction: 'up' | 'down',
  report?: ReportTableKeyRefusal
): boolean {
  const state = surface.state();
  const tableId = wholeSelectedTable(surface.layout(), state.cellSelection, state.selection);
  if (tableId === null) return false;
  if (isFloatingTable(surface.layout(), tableId)) return true;
  const plan = tableStepPlan(partOfTableIn(surface.session, tableId), tableId, direction);
  // A refusal, such as a move in suggesting mode or past the story edge, goes to `report`.
  applyForKey(surface, plan, report);
  return true;
}
