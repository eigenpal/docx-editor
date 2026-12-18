// Keys that act on the content control at the caret: Enter and Shift+Enter in a plain text
// control (`plain-text-control-enter.ts`), Space on a check box, and Option+Down (Alt+Down) on a
// drop-down, combo box, or date control.

import type { SemanticLayout, SemanticSelection } from '@docx-editor.dev/core/layout';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import { partOfNodeId } from './surface-scope.ts';
import { plainTextControlBreak, type PlainTextControlBreak } from './plain-text-control-enter.ts';
import { LINE_BREAK_TEXT } from '../store/store/tree-op-inline-elements.ts';

/**
 * A line break typed into the caret's control. Typing names the caret's control as the owner
 * of the insert, so a break at the control's trailing edge stays inside it. The store writes
 * the line break character as `w:br` (`CT_Br`, ECMA-376 Part 1, §17.3.3.1).
 */
export function controlLineBreak(surface: PaginatedSurface): void {
  surface.type(LINE_BREAK_TEXT);
}

export function plainTextBreakAt(
  surface: PaginatedSurface,
  lineBreak: boolean
): PlainTextControlBreak | null {
  // Typed keys can still be queued: their landing is the caret the break goes after.
  surface.flushPendingInput();
  const { anchor, head } = surface.state().selection;
  if (anchor.paragraphId !== head.paragraphId || anchor.offset !== head.offset) return null;
  const part = partOfNodeId(surface.session, head.paragraphId) ?? surface.session.part();
  const key = lineBreak ? 'lineBreak' : 'paragraph';
  return plainTextControlBreak(part, head.paragraphId, head.offset, key);
}

/** Control kinds whose list or calendar Option+Down (Alt+Down) opens. */
const LIST_WIDGET_KINDS: ReadonlySet<string> = new Set(['dropdown', 'comboBox', 'date']);

/**
 * The keyboard way to a control's widget: Space toggles the check box at the caret (`w14:checkbox`),
 * and Option+Down (Alt+Down) opens the list of a drop-down (`w:dropDownList`, ECMA-376 Part 1,
 * §17.5.2.15) or combo box (§17.5.2.5), or the calendar of a date control (§17.5.2.7).
 * Returns whether the key went to a widget.
 */
export function controlWidgetKey(surface: PaginatedSurface, event: KeyboardEvent): boolean {
  const space = event.key === ' ' && !event.altKey && !event.ctrlKey && !event.metaKey;
  const listKey =
    event.key === 'ArrowDown' &&
    event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey;
  if (!space && !listKey) return false;
  const control = surface.contentControls.atCaret();
  if (!control) return false;
  if (space ? control.controlType !== 'checkbox' : !LIST_WIDGET_KINDS.has(control.controlType))
    return false;
  surface.contentControls.activate(control.id, control.controlType);
  return true;
}

/**
 * Whether typed text would land inside a drop-down list (`w:dropDownList`, ECMA-376 Part 1,
 * §17.5.2.15). Its value is one of its list items, so typing there does nothing: the list
 * (Alt+Down) is how a value changes. A caret at an edge of the control can sit beside it, so
 * only a caret inside it, or a selection within it, counts.
 */
export function typingInDropdown(layout: SemanticLayout, selection: SemanticSelection): boolean {
  const { anchor, head } = selection;
  if (anchor.paragraphId !== head.paragraphId) return false;
  const from = Math.min(anchor.offset, head.offset);
  const to = Math.max(anchor.offset, head.offset);
  return (layout.contentControls ?? []).some(({ controlType, level, range }) => {
    if (controlType !== 'dropdown' || level !== 'inline') return false;
    if (range?.paragraphId !== head.paragraphId) return false;
    return from === to
      ? range.start < from && from < range.end
      : range.start <= from && to <= range.end;
  });
}

// Enter splits a w:p (CT_P, ECMA-376 Part 1 §17.3.1.22), except where a
// control takes a w:br instead (CT_Br, §17.3.3.1). A page break never does.
export function insertBreak(
  surface: PaginatedSurface,
  command: import('./surface-format-batch.ts').BreakCommand,
  fromKey = false
) {
  const inControl =
    command === 'insertPageBreak' ? null : plainTextBreakAt(surface, command === 'insertLineBreak');
  if (inControl === 'lineBreak') controlLineBreak(surface);
  else if (inControl === 'none') {
    // A single-line plain text control takes no break.
  } else if (command === 'insertPageBreak') surface.insertPageBreak();
  else if (command === 'insertLineBreak') surface.insertLineBreak();
  // Enter on an empty list item ends the list rather than making another empty one.
  else if (!fromKey || !surface.exitListOnEmptyItem()) surface.splitParagraph();
}
