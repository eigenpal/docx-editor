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
import { wholeTableCellSelection } from '../layout/semantic-cell-selection.ts';
import type { BlockFragmentRecord, SemanticLayout } from '../layout/semantic-records.ts';
import type { OoxmlPart } from '../store/package/ooxml-tree.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import { partOfTableIn } from './surface-table-story.ts';
import { moveTablePlan } from './surface-table-drag.ts';
import { TABLE_MOVE_LOCKED_REFUSAL, tableStepTarget } from './surface-table-move-gaps.ts';
import type { TableCommandPlan } from './table-command-plan.ts';
import { applyForKey, type ReportTableKeyRefusal } from './surface-table-tab.ts';

/**
 * The plan of one keyboard step of `tableId`, or null at the edge of its story. A step past
 * locked content is a refused plan, so the key reports why the table stays.
 */
export function tableStepPlan(
  part: OoxmlPart,
  tableId: string,
  direction: 'up' | 'down'
): TableCommandPlan | null {
  const before = tableStepTarget(part, tableId, direction);
  if (before === 'locked') {
    return { ok: false, code: 'locked', reason: TABLE_MOVE_LOCKED_REFUSAL };
  }
  return before === null ? null : moveTablePlan(tableId, before);
}

/** The table whose every cell `cells` selects, or null. */
export function wholeSelectedTable(
  layout: SemanticLayout,
  cells: CellSelection | null
): string | null {
  if (!cells) return null;
  const whole = wholeTableCellSelection(layout, cells.tableId);
  if (!whole || whole.cellIds.length !== cells.cellIds.length) return null;
  const selected = new Set(cells.cellIds);
  return whole.cellIds.every((id) => selected.has(id)) ? cells.tableId : null;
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
 * whether the key was taken: at the edge of the story it is taken and nothing moves.
 */
export function moveWholeTableByKey(
  surface: PaginatedSurface,
  direction: 'up' | 'down',
  report?: ReportTableKeyRefusal
): boolean {
  const tableId = wholeSelectedTable(surface.layout(), surface.state().cellSelection);
  if (tableId === null) return false;
  if (isFloatingTable(surface.layout(), tableId)) return true;
  const plan = tableStepPlan(partOfTableIn(surface.session, tableId), tableId, direction);
  // A refusal, such as a move in suggesting mode, goes to `report` with its reason.
  if (plan) applyForKey(surface, plan, report);
  return true;
}
