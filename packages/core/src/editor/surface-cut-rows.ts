// Cut of whole table rows.
//
// A cut of a cell selection that holds every cell of its rows (`tr`, `CT_Row`, ECMA-376 Part 1,
// 17.4.78; `tc`, `CT_Tc`, 17.4.65) removes those rows from the table (`tbl`, `CT_Tbl`, 17.4.37)
// with the plan of the
// `deleteRow` command, so the cut and Delete row agree: a cut of every row removes the table,
// suggesting mode proposes row deletions, and one undo step restores the rows. The copy that
// the cut writes marks the rows, so a paste at a caret in a cell inserts them again
// (`clipboard-fragment-codec.ts`). A cut of some cells only keeps the rows and clears the cells.
//
// Only the main story copies rows with their properties, so only there a cut removes them. In
// a header, footer, or note a cut keeps the rows and clears the cells.

import { selectedRowsTarget } from './cell-selection-rows.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import { suggestingAuthorOf } from './table-cell-structure-plan.ts';
import { planTableCommand, type TableCommandPlan } from './table-command-plan.ts';

type CutRowsSurface = Pick<
  PaginatedSurface,
  'state' | 'layout' | 'session' | 'editingMode' | 'author' | 'activeScope'
>;

/**
 * Whether a cut of the selection removes whole rows. The cut then writes the clipboard only
 * when the rows go, so a refused cut, of a whole table in suggesting mode for example, is not
 * a copy.
 */
export function selectionCutsRows(surface: CutRowsSurface): boolean {
  const { cellSelection } = surface.state();
  return (
    cellSelection !== null &&
    surface.activeScope().kind === 'body' &&
    selectedRowsTarget(surface.session.part(), cellSelection) !== null
  );
}

/**
 * The `deleteRow` plan that a cut of the selection runs, or null when the cut clears cells. When
 * the commit is refused, by the collaboration gate for example, the cells stay selected.
 */
export function cutRowsPlan(surface: CutRowsSurface): TableCommandPlan | null {
  const { selection, cellSelection } = surface.state();
  if (!cellSelection || !selectionCutsRows(surface)) return null;
  const plan = planTableCommand({
    command: { type: 'deleteRow' },
    part: surface.session.part(),
    layout: surface.layout(),
    storeRevision: surface.session.packageRevision(),
    selection,
    cellSelection,
    themeColors: surface.session.documentThemeColors(),
    editable: surface.session.editable,
    viewing: surface.editingMode() === 'view',
    ...suggestingAuthorOf(surface),
  });
  return plan.ok && plan.selection.kind === 'adoptCommittedCaret'
    ? { ...plan, selection: { ...plan.selection, refusalKeepsCells: true } }
    : plan;
}
