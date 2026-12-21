// A right-click on a field in the text of a note, split from `surface-pointer.ts`.
//
// A note that is not being edited answers a right-click with the note menu: delete, convert,
// and properties. A field result in its text (`w:fldSimple`, CT_SimpleField, ECMA-376 Part 1,
// 17.16.19; or a field between `w:fldChar` marks, CT_FldChar, 17.16.18) has rows of its own,
// such as Update field. So a right-click on that field opens the note with the caret at the
// press, as a press in body text places the caret, and the document menu answers it.
//
// Field results do not take pointer events, so the press finds the field from layout, not from
// the DOM target. The press marks the pages layer (`NOTE_FIELD_PRESS_ATTRIBUTE`), so the note
// menu leaves the `contextmenu` that follows to the document menu. The note opens at that
// `contextmenu`, not at the press: its repaint replaces the pressed node, and a `contextmenu`
// on a detached node never reaches a menu. The path of an event is fixed when dispatch starts.

import { hitTestFragments, type SemanticHit } from '../layout/semantic-hit-test.ts';
import type {
  CaretGeometry,
  SemanticPosition,
  SemanticSelection,
} from '../layout/semantic-interaction.ts';
import type {
  BlockFragmentRecord,
  LineRecord,
  SemanticLayout,
  TextMeasurer,
} from '../layout/semantic-records.ts';
import { NOTE_FIELD_PRESS_ATTRIBUTE } from './note-context-menu.ts';
import { findNoteAtPagePoint, pagePointAt } from './surface-scope.ts';

/** What the press reads from the pointer controller. */
export interface NoteFieldPressHost {
  readonly pagesLayer: HTMLElement;
  layout(): SemanticLayout;
  /**
   * The laid-out pages with every story, also while a text box is being edited: `layout()`
   * then holds the box alone.
   */
  pageLayout?(): SemanticLayout;
  /** Leave the text box being edited, if any, and restore the selection from before it. */
  leaveTextbox?(): void;
  measurer(): TextMeasurer | undefined;
  pageOffsetX(pageIndex: number): number;
  focus(): void;
  setSelection(next: SemanticSelection, caret?: CaretGeometry): void;
  viewing?(): boolean;
  activeNote?(): { readonly scopeId: string } | null;
  enterNote?(
    scopeId: string,
    position?: { paragraphId: string; offset: number },
    pageIndex?: number
  ): void;
  refusesCaret?(position: SemanticSelection['head']): boolean;
}

/** The pointer controller's own geometry, for the press. */
export interface NoteFieldPressGeometry {
  sheetPoint(clientX: number, clientY: number): { x: number; y: number };
  /** The hit in the open note's story. */
  resolve(clientX: number, clientY: number): SemanticHit | null;
  insideSelection(position: SemanticSelection['head']): boolean;
}

/** Whether `position` is inside `selection`, or at one of its ends, in story order. */
export function withinSelection(
  isBefore: (a: SemanticPosition, b: SemanticPosition) => boolean,
  selection: SemanticSelection,
  position: SemanticPosition
): boolean {
  const reversed = isBefore(selection.head, selection.anchor);
  const from = reversed ? selection.head : selection.anchor;
  const to = reversed ? selection.anchor : selection.head;
  return !isBefore(position, from) && !isBefore(to, position);
}

function lineIn(fragments: readonly BlockFragmentRecord[], lineId: string): LineRecord | null {
  for (const fragment of fragments) {
    if (fragment.kind === 'paragraph') {
      const line = fragment.lines.find((entry) => entry.id === lineId);
      if (line) return line;
      continue;
    }
    for (const row of fragment.rows) {
      for (const cell of row.cells) {
        const line = lineIn(cell.blocks, lineId);
        if (line) return line;
      }
    }
  }
  return null;
}

interface NoteFieldHit {
  readonly scopeId: string;
  readonly pageIndex: number;
  readonly hit: SemanticHit;
}

/**
 * The note and the hit of a press on the result of a field in note text, or null. A legacy
 * form field is left out: it takes its press itself. Viewing mode opens no note.
 */
function noteFieldAt(
  event: MouseEvent,
  host: NoteFieldPressHost,
  geometry: NoteFieldPressGeometry
): NoteFieldHit | null {
  if (host.viewing?.()) return null;
  // The page layout, with its notes, also while a text box is being edited.
  const layout = host.pageLayout?.() ?? host.layout();
  const sheet = geometry.sheetPoint(event.clientX, event.clientY);
  const note = findNoteAtPagePoint(pagePointAt(layout, sheet, host.pageOffsetX));
  if (!note) return null;
  const measurer = host.measurer();
  const hit = hitTestFragments(layout, note.pageIndex, note.fragments, note.local, {
    ...(measurer ? { measurer } : {}),
  });
  return hitOnField(note.fragments, hit)
    ? { scopeId: note.scopeId, pageIndex: note.pageIndex, hit }
    : null;
}

/**
 * Whether `hit`, a hit test of `fragments`, is on the glyphs of a field result. A legacy form
 * field is left out: it takes its press itself.
 */
export function hitOnField(
  fragments: readonly BlockFragmentRecord[],
  hit: SemanticHit | null
): hit is SemanticHit {
  if (!hit?.onGlyphs) return false;
  const { paragraphId, offset } = hit.position;
  return !!lineIn(fragments, hit.lineId)?.spans.some(
    (span) =>
      span.fieldAtom &&
      !span.fieldAtom.formField &&
      span.range.paragraphId === paragraphId &&
      span.range.start <= offset &&
      offset <= span.range.end
  );
}

/**
 * Read a secondary press. True when it landed on a field in note text: the press then leaves
 * the selection alone, and marks the pages layer for the note menu.
 */
export function pressOnNoteField(
  event: MouseEvent,
  host: NoteFieldPressHost,
  geometry: NoteFieldPressGeometry
): boolean {
  const field = noteFieldAt(event, host, geometry);
  if (field) host.pagesLayer.setAttribute(NOTE_FIELD_PRESS_ATTRIBUTE, '');
  else host.pagesLayer.removeAttribute(NOTE_FIELD_PRESS_ATTRIBUTE);
  return field !== null;
}

/**
 * Place the caret for the `contextmenu` of a press on a field in note text. A press inside the
 * selection of the open note keeps it. False when the press did not land on such a field.
 */
export function placeCaretAtNoteField(
  event: MouseEvent,
  host: NoteFieldPressHost,
  geometry: NoteFieldPressGeometry
): boolean {
  if (!host.pagesLayer.hasAttribute(NOTE_FIELD_PRESS_ATTRIBUTE)) return false;
  host.pagesLayer.removeAttribute(NOTE_FIELD_PRESS_ATTRIBUTE);
  const field = noteFieldAt(event, host, geometry);
  if (!field) return false;
  if (host.activeNote?.()?.scopeId === field.scopeId) {
    const hit = geometry.resolve(event.clientX, event.clientY);
    if (!hit || geometry.insideSelection(hit.position) || host.refusesCaret?.(hit.position))
      return true;
    host.focus();
    host.setSelection({ anchor: hit.position, head: hit.position }, hit.caret);
    return true;
  }
  host.focus();
  // A press in a note is a press outside the box being edited. The primary press leaves the
  // box at `pointerdown`; a secondary press leaves it here, so the note opens over the body.
  host.leaveTextbox?.();
  const { paragraphId, offset } = field.hit.position;
  host.enterNote?.(field.scopeId, { paragraphId, offset }, field.pageIndex);
  return true;
}
