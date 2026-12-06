// The plans of a table's hover insert controls: the "+" inserts a row below or a column to the
// right. A row is a `w:tr` (`CT_Row`, ECMA-376 §17.4.78); a column is a `w:gridCol`
// (`CT_TblGridCol`, §17.4.16) and the `w:tc` cells (`CT_Tc`, §17.4.65) that cover it. The
// controls paint from these plans, so a control the engine would refuse shows as unavailable,
// and a click applies the same plan the matching command builds.
//
// The hover controls never delete. Delete stays in the context menu and the `deleteRow` and
// `deleteColumn` commands, where the action is explicit.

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

type InsertCommand = Extract<EditorCommand, { type: 'insertRow' | 'insertColumn' }>;

function commandFor(
  input: SurfaceTableInteractionInput,
  hit: TableInsertHit
): InsertCommand | null {
  const ref = findTableOccurrence(input.layout, hit.tableId, hit.rowId, hit.isHeaderRepeat);
  if (!ref) return null;
  if (hit.kind === 'insertRow') {
    const target = tableRowOccurrenceTargetFrom(hit.sourceRevision, ref);
    return { type: 'insertRow', where: 'below', target };
  }
  const cell = ref.row.cells.find((candidate) => candidate.gridColumnId === hit.gridColumnId);
  const target = cell ? tableColumnOccurrenceTargetFrom(hit.sourceRevision, ref, cell) : null;
  if (!target) return null;
  return { type: 'insertColumn', where: 'right', target };
}

/**
 * The plan of the "+" for `hit`, or null when the row or the column is no longer in the layout.
 * Reads only; writes nothing.
 */
export function tableHoverPlan(
  session: TreeDocxSessionView,
  input: SurfaceTableInteractionInput,
  hit: TableInsertHit
): TableCommandPlan | null {
  const command = commandFor(input, hit);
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
