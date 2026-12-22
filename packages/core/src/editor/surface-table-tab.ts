// Tab and Shift+Tab in a table cell move between cells: the cell they reach has its content
// selected, so typing replaces it. That holds from a caret, from text selected in the cell, from
// a whole selected cell, and in a list item (whose level stays). Tab in the last cell adds a row
// below and puts the caret in its first cell; Shift+Tab in the first cell stays. With several
// cells selected, both select the content of the first of them. A tab character in a cell takes
// Option+Tab or Ctrl+Tab, with or without Shift; browsers usually keep Ctrl+Tab for switching
// tabs. Over several selected cells those keys do nothing rather than clear the cells.
//
// Only the selection head counts. Tables in headers, footers, and notes behave the same;
// tables in text boxes are not indexed, so Tab there keeps the paragraph behavior. When the
// row cannot be added (a locked table, or suggesting mode with no author), Tab in the last
// cell adds nothing and reports the refusal (`surface-table-key-refusal.ts`).

import { isApplePlatform } from '@docx-editor.dev/i18n';
import { cellAddressAt } from '../layout/semantic-cell-selection.ts';
import { cellInTabOrder, paragraphsInTableCell } from '../layout/table-tab-order.ts';
import { findNode } from '../store/package/ooxml-edit.ts';
import { paragraphLength } from '../store/store/tree-op-segments.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import { paragraphMaybeInTableCell } from './caret-table-candidate.ts';
import { partOfNodeId } from './surface-scope.ts';
import { suggestingAuthorOf } from './table-cell-structure-plan.ts';
import { planTableCommand, type TableCommandPlan } from './table-command-plan.ts';
import type { TableKeyRefusal } from './surface-table-key-refusal.ts';

/** Where a table key sends a refusal that has no command caller to return to. */
export type ReportTableKeyRefusal = (refusal: TableKeyRefusal) => void;

/** Apply `plan` for a key, and report a refusal. Answers whether the plan landed. */
export function applyForKey(
  surface: Pick<PaginatedSurface, 'applyTableCommandPlan'>,
  plan: TableCommandPlan,
  report: ReportTableKeyRefusal | undefined
): boolean {
  const result = surface.applyTableCommandPlan(plan);
  if (!result.ok) report?.({ reason: result.reason, published: plan.ok });
  return result.ok;
}
import { moveWholeTableByKey } from './surface-table-keyboard-move.ts';

/** Whether a Tab key types a tab character in a cell instead of moving to the next one. */
export function tabTypesTabInCell(event: Pick<KeyboardEvent, 'altKey' | 'ctrlKey'>): boolean {
  return event.altKey || event.ctrlKey;
}

/**
 * Whether the selection head can sit in a table cell: false only when no w:tc (CT_Tc, ECMA-376
 * Part 1 §17.4.65) holds its w:p (CT_P, §17.3.1.22) in the body, header, footer, or note. The
 * ancestors answer that, so a key outside a table does not index every cell of the layout.
 */
function headMaybeInTableCell(surface: PaginatedSurface): boolean {
  const { session } = surface;
  const id = surface.state().selection.head.paragraphId;
  // An id with no part name is looked up in the body only. Another story would build its index.
  const part = (id.includes('#') && partOfNodeId(session, id)) || session.part();
  return paragraphMaybeInTableCell(part, id);
}

/** Whether the selection head sits in a table cell. */
export function selectionHeadInTableCell(surface: PaginatedSurface): boolean {
  if (!headMaybeInTableCell(surface)) return false;
  return cellAddressAt(surface.layout(), surface.state().selection.head.paragraphId) !== null;
}

/**
 * Moves the selection to the next or previous cell of the table that holds its head, selecting
 * that cell's content. Answers false outside a table, so the caller keeps its own Tab.
 */
export function moveByTabInTable(
  surface: PaginatedSurface,
  direction: 'next' | 'previous',
  report?: ReportTableKeyRefusal
): boolean {
  if (!headMaybeInTableCell(surface)) return false;
  const { selection, cellSelection } = surface.state();
  const target = cellInTabOrder(surface.layout(), selection.head.paragraphId, direction);
  if (target === null) return false;
  const firstSelected =
    cellSelection && cellSelection.cellIds.length > 1 && cellSelection.cellIds[0];
  if (firstSelected) {
    selectCellContent(
      surface,
      paragraphsInTableCell(surface.layout(), cellSelection.tableId, firstSelected)
    );
    return true;
  }
  if (target === 'end') {
    if (direction === 'next') addRowAndEnterIt(surface, report);
    return true;
  }
  selectCellContent(surface, target.paragraphIds);
  return true;
}

function selectCellContent(surface: PaginatedSurface, paragraphIds: readonly string[]): void {
  const first = paragraphIds[0];
  const last = paragraphIds.at(-1);
  if (first === undefined || last === undefined) return;
  const lastNode = findNode(partOfNodeId(surface.session, last) ?? surface.session.part(), last);
  const end = lastNode?.kind === 'paragraph' ? paragraphLength(lastNode) : 0;
  surface.setSelection({
    anchor: { paragraphId: first, offset: 0 },
    head: { paragraphId: last, offset: end },
  });
}

/** Tab in the last cell: a row below the head's row, with the caret in its first cell. */
function addRowAndEnterIt(surface: PaginatedSurface, report?: ReportTableKeyRefusal): void {
  const state = surface.state();
  const plan = planTableCommand({
    command: { type: 'insertRow', where: 'below' },
    part: partOfNodeId(surface.session, state.selection.head.paragraphId) ?? surface.session.part(),
    layout: surface.layout(),
    storeRevision: surface.session.packageRevision(),
    selection: state.selection,
    cellSelection: state.cellSelection,
    themeColors: surface.session.documentThemeColors(),
    editable: surface.session.editable,
    viewing: surface.editingMode() === 'view',
  });
  if (!applyForKey(surface, plan, report)) return;
  const added = cellInTabOrder(surface.layout(), state.selection.head.paragraphId, 'next');
  const first = typeof added === 'object' ? added?.paragraphIds[0] : undefined;
  if (first !== undefined)
    surface.setSelection({
      anchor: { paragraphId: first, offset: 0 },
      head: { paragraphId: first, offset: 0 },
    });
}

/**
 * The row-move chord: Control+Shift+Up or Down on Apple platforms, where Option+Shift extends
 * the selection to a paragraph edge, and Alt+Shift+Up or Down elsewhere.
 */
export function isRowMoveChord(event: KeyboardEvent, apple = isApplePlatform()): boolean {
  if (!event.shiftKey || event.metaKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) {
    return false;
  }
  return apple ? event.ctrlKey && !event.altKey : event.altKey && !event.ctrlKey;
}

/**
 * The row-move chord (`isRowMoveChord`) in a table moves the selected rows one step, as `moveRow`
 * does. Answers whether the key was for a table: outside one it is left to the caller. A
 * refused move, at the table's edge for example, takes the key, moves nothing, and goes to
 * `report`.
 */
export function moveRowByKey(
  surface: PaginatedSurface,
  direction: 'up' | 'down',
  report?: ReportTableKeyRefusal
): boolean {
  // A read-only surface keeps the keys for extending the selection.
  if (!surface.session.editable || surface.editingMode() === 'view') return false;
  if (!selectionHeadInTableCell(surface)) return false;
  // With the whole table selected, the chord moves the table among its sibling blocks.
  if (moveWholeTableByKey(surface, direction, report)) return true;
  const state = surface.state();
  const plan = planTableCommand({
    command: { type: 'moveRow', direction },
    part: partOfNodeId(surface.session, state.selection.head.paragraphId) ?? surface.session.part(),
    layout: surface.layout(),
    storeRevision: surface.session.packageRevision(),
    selection: state.selection,
    cellSelection: state.cellSelection,
    themeColors: surface.session.documentThemeColors(),
    editable: true,
    viewing: false,
    ...suggestingAuthorOf(surface),
  });
  applyForKey(surface, plan, report);
  return true;
}
