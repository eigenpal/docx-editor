/**
 * Table row and column move commands for the Editor facade.
 *
 * Separated from `editor.ts` so the facade file stays under the max-lines gate. Re-exported
 * from `editor.ts`, so consumers keep importing `@docx-editor.dev/core/contracts/editor`.
 */

import type { TableColumnOccurrenceTarget, TableRowOccurrenceTarget } from './table-targets.ts';

/** Moves rows (`w:tr`) and columns (`w:gridCol` with their `w:tc`) inside their table. */
export interface EditorTableMoveCommands {
  /**
   * Move the selected rows one step up or down, as one undoable edit that keeps their
   * content and identity.
   *
   * A step passes one row, or one whole group of rows that a vertical merge (`w:vMerge`)
   * joins; the selection widens to whole merge groups the same way. Each row keeps its own
   * properties. Header rows (`w:tblHeader`, `CT_OnOff`, ECMA-376 Part 1 §17.4.49) repeat only
   * as a run from the first row, so a body row never moves above them, header rows move only
   * among themselves, and a row that moves down into another table lands below its header
   * rows. The first body row moves up out of its table past the header rows, when a block is
   * above the table to pass. In suggesting mode the moved rows become a tracked row
   * insertion and a copy stays at the source as a tracked row deletion.
   */
  moveRow: { direction: 'up' | 'down'; target?: TableRowOccurrenceTarget };
  /**
   * Move the selected columns one step left or right, as one undoable edit. Left and right
   * are visual, so they follow a right-to-left table. A step passes one column, or one group
   * of columns that a cell spanning them (`w:gridSpan`) joins. Not available in suggesting
   * mode, which has no tracked form for it.
   */
  moveColumn: { direction: 'left' | 'right'; target?: TableColumnOccurrenceTarget };
}
