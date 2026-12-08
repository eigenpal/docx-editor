// A right-click on a field in a body text box that is not being edited.
//
// A text box (`w:txbxContent`, CT_TxbxContent, ECMA-376 Part 1, §20.4.2.38) that is not being
// edited is a drawing. A right-click on it keeps the selection, so the menu acts on the
// selected object or text. A field result in its text (`w:fldSimple`, CT_SimpleField,
// §17.16.19; or a field between `w:fldChar` marks, CT_FldChar, §17.16.18), such as a REF
// (§17.16.5.51), has rows of its own, such as Update field. So a right-click on the glyphs of
// that field enters the box with the caret at the press, and the document menu answers it. A
// press beside the field, on plain box text, or on the box border keeps the selection.
//
// Field results do not take pointer events, so the press finds the box and the field from
// layout. This also works while a header, footer, or note is open and the body takes no
// pointer events. The box opens at the `contextmenu`, as a note does for a field in note text:
// the menu reads the selection at that event. A box in a header or footer is left out: its
// fields do not update.

import { hitTestFragments, pageAtY } from '../layout/semantic-hit-test.ts';
import type { SemanticHit } from '../layout/semantic-hit-test.ts';
import type { SemanticPosition } from '../layout/semantic-interaction.ts';
import { textboxDrawingsOnPage } from '../layout/textbox-drawing-records.ts';
import { hitOnField, type NoteFieldPressHost } from './surface-pointer-note-field.ts';
import { isElementNode } from './host-realm.ts';

/** What the press reads from the pointer controller. */
export interface TextboxFieldPressHost extends NoteFieldPressHost {
  /** Enter the body text box of drawing `drawingNodeId`. False when it takes no caret. */
  enterTextbox?(drawingNodeId: string): boolean;
  exitNote?(restoreBody?: boolean): void;
}

/** The pointer controller's own geometry, for the press. */
export interface TextboxFieldPressGeometry {
  sheetPoint(clientX: number, clientY: number): { x: number; y: number };
  /** The hit in the body story, or in the box being edited. */
  resolveBody(clientX: number, clientY: number): SemanticHit | null;
}

/**
 * Targets whose own menu or story a press keeps: the header and footer layers, a note, a
 * widget, and the box being edited, whose press already placed the caret.
 */
const KEEPS_PRESS =
  '[data-docx-hf], [data-docx-hf-front], [data-docx-hf-behind], [data-docx-note-scope], ' +
  '[data-docx-cc-widget], .docx-image-selection-overlay, ' +
  '.docx-drawing-textbox[data-docx-textbox-active="true"], input, textarea, select';

/**
 * The box drawing and the hit of a press on a field result in its text, or null. The box is
 * found from layout, not from the target: while a header, footer, or note is open, the body
 * takes no pointer events, and the press reaches the page under the box.
 */
function textboxFieldAt(
  event: MouseEvent,
  host: TextboxFieldPressHost,
  geometry: TextboxFieldPressGeometry
): {
  readonly drawingNodeId: string;
  readonly anchor: SemanticPosition;
  readonly hit: SemanticHit;
} | null {
  if (host.viewing?.() || !isElementNode(event.target)) return null;
  if (event.target.closest(KEEPS_PRESS)) return null;
  // Read before the page layout: it lands pending input first.
  const current = host.layout();
  const layout = host.pageLayout?.() ?? current;
  const sheet = geometry.sheetPoint(event.clientX, event.clientY);
  const pageIndex = pageAtY(layout, sheet.y);
  const page = layout.pages[pageIndex];
  if (!page) return null;
  const x = sheet.x - host.pageOffsetX(pageIndex) - page.contentBox.x;
  const y = sheet.y - page.contentBox.y;
  const measurer = host.measurer();
  // Painted later is in front: inline boxes paint after anchored ones.
  for (const drawing of [...textboxDrawingsOnPage(page)].reverse()) {
    // A box behind the text leaves the press to the text in front of it. A turned box takes
    // no caret, and its text is not where the unturned story places it.
    if ('behindDocument' in drawing && drawing.behindDocument) continue;
    if (drawing.transform.rotationDegrees !== 0) continue;
    if (x < drawing.x || x > drawing.x + drawing.width) continue;
    if (y < drawing.y || y > drawing.y + drawing.height) continue;
    // The story is laid out at `drawing + contentOffset` in page content coordinates.
    const story = drawing.textboxStory;
    if (story.contentRotation !== undefined) return null;
    const local = {
      x: x - drawing.x - story.contentOffset.x,
      y: y - drawing.y - story.contentOffset.y,
    };
    const hit = hitTestFragments(layout, pageIndex, story.fragments, local, {
      ...(measurer ? { measurer } : {}),
    });
    // The topmost box under the press takes it, on a field or not.
    if (!hitOnField(story.fragments, hit)) return null;
    const anchor = { paragraphId: drawing.paragraphId, offset: drawing.start };
    return { drawingNodeId: drawing.drawingNodeId, anchor, hit };
  }
  return null;
}

/**
 * Place the caret for the `contextmenu` of a press on a field in a body text box that is not
 * being edited. False when the press did not land on such a field, or the box takes no caret.
 */
export function placeCaretAtTextboxField(
  event: MouseEvent,
  host: TextboxFieldPressHost,
  geometry: TextboxFieldPressGeometry
): boolean {
  const field = textboxFieldAt(event, host, geometry);
  if (!field || host.refusesCaret?.(field.hit.position)) return false;
  if (host.activeNote?.()) {
    // The note closes with the body caret at the box, not at the caret from before the note:
    // a move there would scroll the pages, and a scroll closes the menu.
    host.exitNote?.(false);
    host.setSelection({ anchor: field.anchor, head: field.anchor });
  }
  // Entering leaves an open header or footer, as a press in the box does.
  if (!host.enterTextbox?.(field.drawingNodeId)) return false;
  host.focus();
  // The caret geometry comes from the box layout, now that the box is being edited.
  const placed = geometry.resolveBody(event.clientX, event.clientY);
  const { position } = field.hit;
  const caret =
    placed &&
    placed.position.paragraphId === position.paragraphId &&
    placed.position.offset === position.offset
      ? placed.caret
      : undefined;
  host.setSelection({ anchor: position, head: position }, caret);
  return true;
}
