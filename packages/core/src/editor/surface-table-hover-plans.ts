// The plans of a table's hover handles. The row and column handles insert, move, and, from
// their options menu, delete a row or a column. A row is a `w:tr` (`CT_Row`, ECMA-376
// §17.4.78); a column is a `w:gridCol` (`CT_TblGridCol`, §17.4.16) and the `w:tc` cells
// (`CT_Tc`, §17.4.65) that cover it. The controls paint from these plans, so a control the
// engine would refuse shows as unavailable, and activation applies the same plan the matching
// command builds.
//
// No handle button deletes with one press. Delete is an explicit row of the options menu and
// of the context menu.

import type { EditorCommand } from '../contracts/editor.ts';
import type { TableInteractionHit } from '../layout/semantic-table-interaction.ts';
import {
  findTableOccurrence,
  tableColumnOccurrenceTargetFrom,
  tableRowOccurrenceTargetFrom,
} from '../layout/table-interaction-targets.ts';
import type { TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import { suggestingRefusalIn } from './surface-suggesting-structure.ts';
import { partOfTableIn } from './surface-table-story.ts';
import { planTableCommand, type TableCommandPlan } from './table-command-plan.ts';
import type { SurfaceTableInteractionInput } from './surface-table-interaction.ts';

/** A hover hit on a row's or a column's handle. */
export type TableInsertHit = Extract<TableInteractionHit, { kind: 'insertRow' | 'insertColumn' }>;

/** A row or column command of a hover handle, without its target: the hit names that. */
export type TableHandleCommand =
  | { readonly type: 'insertRow'; readonly where: 'above' | 'below' }
  | { readonly type: 'insertColumn'; readonly where: 'left' | 'right' }
  | { readonly type: 'moveRow'; readonly direction: 'up' | 'down' }
  | { readonly type: 'moveColumn'; readonly direction: 'left' | 'right' }
  | { readonly type: 'deleteRow' }
  | { readonly type: 'deleteColumn' };

/** The "+" of a handle: a row below, or a column to the right. */
export function insertCommandOf(hit: TableInsertHit): TableHandleCommand {
  return hit.kind === 'insertRow'
    ? { type: 'insertRow', where: 'below' }
    : { type: 'insertColumn', where: 'right' };
}

function commandFor(
  input: SurfaceTableInteractionInput,
  hit: TableInsertHit,
  command: TableHandleCommand
): EditorCommand | null {
  const ref = findTableOccurrence(input.layout, hit.tableId, hit.rowId, hit.isHeaderRepeat);
  if (!ref) return null;
  const rowCommand =
    command.type === 'insertRow' || command.type === 'moveRow' || command.type === 'deleteRow';
  if (rowCommand) {
    if (hit.kind !== 'insertRow') return null;
    return { ...command, target: tableRowOccurrenceTargetFrom(hit.sourceRevision, ref) };
  }
  if (hit.kind !== 'insertColumn') return null;
  const cell = ref.row.cells.find((candidate) => candidate.gridColumnId === hit.gridColumnId);
  const target = cell ? tableColumnOccurrenceTargetFrom(hit.sourceRevision, ref, cell) : null;
  if (!target) return null;
  return { ...command, target };
}

/**
 * The plan of `command` for the row or column `hit` names, or null when that row or column is
 * no longer in the layout. `author` is the suggesting author, whose tracked form a row move
 * takes. Reads only; writes nothing.
 */
export function tableHandlePlan(
  session: TreeDocxSessionView,
  input: SurfaceTableInteractionInput,
  hit: TableInsertHit,
  command: TableHandleCommand = insertCommandOf(hit),
  author?: string
): TableCommandPlan | null {
  const editorCommand = commandFor(input, hit, command);
  if (!editorCommand) return null;
  const viewing = input.editingMode === 'view';
  const suggestingAuthor = input.editingMode === 'suggest' ? author?.trim() : undefined;
  const plan = planTableCommand({
    command: editorCommand,
    part: partOfTableIn(session, hit.tableId),
    layout: input.layout,
    storeRevision: input.storeRevision,
    selection: input.selection,
    cellSelection: input.cellSelection,
    themeColors: input.themeColors,
    editable: !viewing,
    viewing,
    ...(suggestingAuthor ? { suggestingAuthor } : {}),
  });
  // Asked here too, so the control shows as unavailable instead of failing when pressed.
  const reason =
    plan.ok && input.editingMode === 'suggest'
      ? suggestingRefusalIn(session, author, plan.ops)
      : null;
  return reason ? { ok: false, code: 'unsupported', reason } : plan;
}
