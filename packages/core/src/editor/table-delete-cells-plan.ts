// The `deleteCells` command: delete the selected cells, or the cell at the caret, and shift the
// cells around them left or up (`w:tc`, CT_Tc, ECMA-376 Part 1 §17.4.65). One
// `shiftTableCells` op, so the edit is one undo step and replicates as tree changes.

import type { EditorCommand } from '@docx-editor.dev/core/contracts/editor';
import type { OoxmlPart } from '../store/package/ooxml-tree.ts';
import { validateTreeOp } from '../store/store/tree-ops.ts';
import type { TreeDocOp } from '../store/store/tree-op-types.ts';
import type {
  TableCommandPlan,
  TableCommandPlannerInput,
  TableCommandSelectionPolicy,
} from './table-command-plan.ts';

/** Localized through `DISABLED_REASON_KEYS` in `@docx-editor.dev/i18n`; keep the sentence. */
export const CELLS_CANNOT_SHIFT_REASON =
  'these cells cannot shift, because a merged cell or an uneven row is in the way';

type DeleteCellsCommand = Extract<EditorCommand, { type: 'deleteCells' }>;

/** Whether the command is a well-formed `deleteCells`. */
export function isDeleteCellsShape(command: EditorCommand): command is DeleteCellsCommand {
  const value = command as { readonly shift?: unknown };
  return (
    command.type === 'deleteCells' &&
    Object.keys(command).every((key) => key === 'type' || key === 'shift') &&
    (value.shift === 'left' || value.shift === 'up')
  );
}

export function planDeleteCells(
  input: TableCommandPlannerInput,
  anchor: {
    readonly tableId: string;
    readonly cellIds: readonly string[];
    readonly isHeaderRepeat: boolean;
  } | null,
  planValidated: (
    part: OoxmlPart,
    ops: readonly TreeDocOp[],
    selection: TableCommandSelectionPolicy
  ) => TableCommandPlan
): TableCommandPlan {
  const { command, part } = input;
  if (!isDeleteCellsShape(command)) {
    return { ok: false, code: 'invalidArgs', reason: 'deleteCells shift must be left or up' };
  }
  if (!anchor)
    return { ok: false, code: 'unsupported', reason: 'the selection is not inside a table' };
  if (anchor.isHeaderRepeat) {
    return { ok: false, code: 'unsupported', reason: 'repeated header rows cannot be edited' };
  }
  const op: TreeDocOp = {
    op: 'shiftTableCells',
    tableId: anchor.tableId,
    cellIds: anchor.cellIds,
    direction: command.shift,
  };
  if (validateTreeOp(part, op) === 'cells-cannot-shift') {
    return { ok: false, code: 'unsupported', reason: CELLS_CANNOT_SHIFT_REASON };
  }
  return planValidated(part, [op], { kind: 'adoptCommittedCaret' });
}
