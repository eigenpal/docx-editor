// Backspace over a block of selected cells.
//
// Whole rows and whole columns are deleted at once, except that suggesting mode strikes the text
// of whole columns. Any other block opens the host's Delete cells dialog with these options, in
// this order: shift the cells left (the default), shift them up, or delete the rows or the
// columns that the block spans (`w:tr`, `CT_Row`, ECMA-376 Part 1 §17.4.78; `w:tc`, `CT_Tc`,
// §17.4.65). The session lists the options the editor can run now, and the reason for each other
// option: suggesting mode, for example, has no tracked form of a shift. With no dialog
// registered, Backspace clears the cells as Delete does.

import type { CanResult, EditorCommand, ExecResult } from '../contracts/editor.ts';
import type { CellSelection } from '@docx-editor.dev/core/layout';
import { cellSelectionSpan, wholeTableCellSelection } from '../layout/semantic-cell-selection.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import type { DeleteCellsOption, DeleteCellsSession } from './popup-sessions.ts';
import { createSessionChrome } from './text-form-field-chrome.ts';

const COMMANDS: Record<DeleteCellsOption, EditorCommand> = {
  shiftLeft: { type: 'deleteCells', shift: 'left' },
  shiftUp: { type: 'deleteCells', shift: 'up' },
  deleteRows: { type: 'deleteRow' },
  deleteColumns: { type: 'deleteColumn' },
};

/** Localized through `DISABLED_REASON_KEYS` in `@docx-editor.dev/i18n`; keep the sentence. */
export const CELLS_CHANGED_REASON = 'the selected cells changed';

const sameCells = (a: CellSelection | null | undefined, b: CellSelection): boolean =>
  !!a &&
  a.tableId === b.tableId &&
  a.cellIds.length === b.cellIds.length &&
  a.cellIds.every((id, index) => id === b.cellIds[index]);

/** Whether every selected cell is still in the table: a peer may have deleted some. */
function stillLaidOut(surface: PaginatedSurface, cells: CellSelection): boolean {
  const table = wholeTableCellSelection(surface.layout(), cells.tableId);
  if (!table) return false;
  const present = new Set(table.cellIds);
  return cells.cellIds.every((id) => present.has(id));
}

export function createDeleteCellsChrome(host: {
  readonly surface: () => PaginatedSurface | null;
  readonly can: (command: EditorCommand) => CanResult;
  readonly exec: (command: EditorCommand) => ExecResult;
}) {
  const chrome = createSessionChrome<DeleteCellsSession>();
  let open: { readonly controller: AbortController; readonly cells: CellSelection } | null = null;

  /** Whether Backspace was handled here. False leaves the key to the default deletion. */
  const backspaceOverCells = (): boolean => {
    const surface = host.surface();
    const cells = surface?.state().cellSelection;
    if (!surface || !cells) return false;
    const span = cellSelectionSpan(surface.layout(), cells);
    // Whole rows first: a block that is the whole table deletes the table.
    if (span.wholeRows) return host.exec(COMMANDS.deleteRows).ok;
    if (span.wholeColumns) {
      // A suggestion strikes the column's text instead, so the key reports no refusal.
      if (surface.editingMode() === 'suggest' && !host.can(COMMANDS.deleteColumns).ok) return false;
      return host.exec(COMMANDS.deleteColumns).ok;
    }
    const options: DeleteCellsOption[] = [];
    const unavailable: Partial<Record<DeleteCellsOption, string>> = {};
    for (const option of Object.keys(COMMANDS) as DeleteCellsOption[]) {
      const can = host.can(COMMANDS[option]);
      if (can.ok) options.push(option);
      else unavailable[option] = can.reason;
    }
    if (options.length === 0) return false;
    open?.controller.abort();
    const controller = new AbortController();
    const session: DeleteCellsSession = {
      options,
      unavailable,
      defaultOption: options[0]!,
      signal: controller.signal,
      apply(option) {
        if (controller.signal.aborted) {
          return { ok: false, code: 'unsupported', reason: 'the Delete cells request has ended' };
        }
        if (!options.includes(option)) {
          return { ok: false, code: 'invalidArgs', reason: `${String(option)} is not offered` };
        }
        // A peer's edit while the dialog was open changed the selection: the deletion would
        // land on cells the reader did not choose. The session stays open to show why.
        const now = host.surface();
        if (!now || !sameCells(now.state().cellSelection, cells) || !stillLaidOut(now, cells)) {
          return { ok: false, code: 'unsupported', reason: CELLS_CHANGED_REASON };
        }
        const result = host.exec(COMMANDS[option]);
        if (result.ok) controller.abort();
        return result;
      },
      cancel() {
        controller.abort();
      },
    };
    controller.signal.addEventListener(
      'abort',
      () => {
        if (open?.controller === controller) open = null;
      },
      { once: true }
    );
    open = { controller, cells };
    if (chrome.request(session)) return true;
    controller.abort();
    return false;
  };

  return {
    surfaceOptions: { onBackspaceOverCells: backspaceOverCells },
    setDeleteCellsChrome: chrome.register,
  };
}
