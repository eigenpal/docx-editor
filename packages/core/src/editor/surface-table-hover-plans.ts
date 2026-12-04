// The plans of a table's hover controls: the "+" inserts a row below or a column to the right,
// and the "−" deletes that row or column. A row is a `w:tr` (`CT_Row`, ECMA-376 §17.4.78); a
// column is a `w:gridCol` (`CT_TblGridCol`, §17.4.16) and the `w:tc` cells (`CT_Tc`, §17.4.65)
// that cover it. The controls paint from these plans, so a control the engine would refuse shows
// as unavailable, and a click applies the same plan the matching command builds.

import type { EditorCommand } from '../contracts/editor.ts';
import type { TableInteractionHit } from '../layout/semantic-table-interaction.ts';
import {
  findTableOccurrence,
  tableColumnOccurrenceTargetFrom,
  tableRowOccurrenceTargetFrom,
} from '../layout/table-interaction-targets.ts';
import type { TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import { partOfTableIn } from './surface-table-story.ts';
import { planTableCommand, type TableCommandPlan } from './table-command-plan.ts';
import type { SurfaceTableInteractionInput } from './surface-table-interaction.ts';

/** A hover hit on a row's or a column's insert control. */
export type TableInsertHit = Extract<TableInteractionHit, { kind: 'insertRow' | 'insertColumn' }>;

type RowOrColumnCommand = Extract<
  EditorCommand,
  { type: 'insertRow' | 'insertColumn' | 'deleteRow' | 'deleteColumn' }
>;

function commandFor(
  input: SurfaceTableInteractionInput,
  hit: TableInsertHit,
  action: 'insert' | 'delete'
): RowOrColumnCommand | null {
  const ref = findTableOccurrence(input.layout, hit.tableId, hit.rowId, hit.isHeaderRepeat);
  if (!ref) return null;
  if (hit.kind === 'insertRow') {
    const target = tableRowOccurrenceTargetFrom(hit.sourceRevision, ref);
    return action === 'insert'
      ? { type: 'insertRow', where: 'below', target }
      : { type: 'deleteRow', target };
  }
  const cell = ref.row.cells.find((candidate) => candidate.gridColumnId === hit.gridColumnId);
  const target = cell ? tableColumnOccurrenceTargetFrom(hit.sourceRevision, ref, cell) : null;
  if (!target) return null;
  return action === 'insert'
    ? { type: 'insertColumn', where: 'right', target }
    : { type: 'deleteColumn', target };
}

/**
 * The plan of the "+" (`insert`) or the "−" (`delete`) for `hit`, or null when the row or the
 * column is no longer in the layout. Reads only; writes nothing.
 */
export function tableHoverPlan(
  session: TreeDocxSessionView,
  input: SurfaceTableInteractionInput,
  hit: TableInsertHit,
  action: 'insert' | 'delete'
): TableCommandPlan | null {
  const command = commandFor(input, hit, action);
  if (!command) return null;
  const viewing = input.editingMode === 'view';
  return planTableCommand({
    command,
    part: partOfTableIn(session, hit.tableId),
    layout: input.layout,
    storeRevision: input.storeRevision,
    selection: input.selection,
    cellSelection: input.cellSelection,
    themeColors: input.themeColors,
    editable: !viewing,
    viewing,
  });
}
