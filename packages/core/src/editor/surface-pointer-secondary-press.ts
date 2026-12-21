// The caret of a secondary press (a right-click, or a Control-click on Apple platforms).
//
// A secondary press outside the selection moves the caret to the press, so the context menu
// acts on the content under the pointer and not on a selection the user cannot see. A press
// inside a range keeps it, so Cut and Copy act on it. A press on a table of contents row moves
// the caret into the row: writes there are refused, but the menu then acts on that table. The
// press is never prevented, so the menu opens.
//
// In the open header or footer story (`w:hdr`, `w:ftr`, `CT_HdrFtr`, ECMA-376 Part 1, §17.10.4,
// §17.10.3) the press moves the caret in that story, so the menu acts on a field under the
// pointer, such as a PAGE field (§17.16.5.44). One part paints on many pages. A press on the
// story of another page moves the open story to that page, so the caret stays on the page
// the user pressed.

import type { SemanticHit } from '../layout/semantic-hit-test.ts';
import type { SemanticPosition, SemanticSelection } from '../layout/semantic-interaction.ts';
import { placeholderAtHit } from './surface-point.ts';
import { placeholderSelectionRange } from './surface-atomic-controls.ts';
import {
  findStoryAtPagePoint,
  pagePointAt,
  hitTestStoryAtLocalPoint,
  isBodyContentPoint,
  storyMatchesBinding,
  type HeaderFooterScopeBinding,
} from './surface-scope.ts';
import { isContextClick } from './pointer-context-click.ts';
import { pressOnNoteField, type NoteFieldPressGeometry } from './surface-pointer-note-field.ts';
import type {
  ActiveHeaderFooterPointerState,
  EnterHeaderFooterPointerRequest,
  PointerHost,
} from './surface-pointer.ts';

/** Targets whose own selection a right-click must keep: widgets and pictures. */
const STORY_PRESS_KEEPS_SELECTION =
  '[data-docx-cc-widget], [data-docx-note-ref], [data-drawing-paragraph-id], ' +
  '.docx-image-selection-overlay, .docx-drawing-textbox, input, textarea, select';
/** The same targets in body text, and the furniture of a closed header or footer. */
const SECONDARY_PRESS_KEEPS_SELECTION = `[data-docx-hf], ${STORY_PRESS_KEEPS_SELECTION}`;

export interface SecondaryPressGeometry extends NoteFieldPressGeometry {
  readonly insideSelection: (position: SemanticPosition) => boolean;
  resolveBody(clientX: number, clientY: number): SemanticHit | null;
  scopeBinding(active: ActiveHeaderFooterPointerState): HeaderFooterScopeBinding;
}

/** Move the caret for a secondary press. See the module comment. */
export function placeCaretForSecondaryPress(
  event: PointerEvent,
  host: PointerHost,
  geometry: SecondaryPressGeometry
): void {
  if (event.pointerType === 'touch') return;
  if (event.button !== 2 && !isContextClick(event)) return;
  // A field in note text takes its caret at the `contextmenu` that follows.
  if (pressOnNoteField(event, host, geometry)) return;
  if (host.activeNote?.()) return;
  const active = host.activeHeaderFooter?.() ?? null;
  if (active) {
    placeStoryCaret(event, host, geometry, active);
    return;
  }
  const target = event.target as Element | null;
  // The text box being edited is the story the press lands in, so it moves the caret there
  // as body text does: a row command from the menu then acts on the cell under the pointer.
  const inEditedBox = !!target?.closest?.('.docx-drawing-textbox[data-docx-textbox-active="true"]');
  if (!inEditedBox && target?.closest?.(SECONDARY_PRESS_KEEPS_SELECTION)) return;
  const layout = host.layout();
  if (
    !inEditedBox &&
    !isBodyContentPoint(layout, geometry.sheetPoint(event.clientX, event.clientY), host.pageOffsetX)
  ) {
    return;
  }
  const hit = geometry.resolveBody(event.clientX, event.clientY);
  if (!hit) return;
  if (geometry.insideSelection(hit.position)) return;
  if (host.refusesCaret?.(hit.position)) return;
  host.focus();
  // A placeholder prompt is selected whole, as a primary press selects it.
  const placeholder = placeholderAtHit(layout, hit);
  if (placeholder) {
    if (host.selectContentControl?.(placeholder.id)) return;
    const unit = placeholderSelectionRange(layout, placeholder);
    if (unit) {
      host.setSelection({ anchor: unit.from, head: unit.to });
      return;
    }
  }
  host.setSelection({ anchor: hit.position, head: hit.position }, hit.caret);
}

/** A secondary press in the open header or footer story. Other presses keep the selection. */
function placeStoryCaret(
  event: PointerEvent,
  host: PointerHost,
  geometry: SecondaryPressGeometry,
  active: ActiveHeaderFooterPointerState
): void {
  if ((event.target as Element | null)?.closest?.(STORY_PRESS_KEEPS_SELECTION)) return;
  const layout = host.layout();
  const sheet = geometry.sheetPoint(event.clientX, event.clientY);
  const storyHit = findStoryAtPagePoint(pagePointAt(layout, sheet, host.pageOffsetX));
  if (!storyHit || !storyMatchesBinding(storyHit.story, geometry.scopeBinding(active))) return;
  const measurer = host.measurer();
  const hit = hitTestStoryAtLocalPoint(
    layout,
    storyHit.pageIndex,
    storyHit.story,
    storyHit.local,
    measurer ? { measurer } : {}
  );
  if (!hit) return;
  if (geometry.insideSelection(hit.position)) return;
  if (host.refusesCaret?.(hit.position)) return;
  host.focus();
  if (storyHit.pageIndex !== active.pageIndex) {
    // The same part on another page: the open story moves to that page, with the caret.
    const request: EnterHeaderFooterPointerRequest = {
      rId: active.rId,
      pageIndex: storyHit.pageIndex,
      kind: storyHit.kind,
      partName: storyHit.story.partName,
      variant: storyHit.story.variant,
      position: hit.position,
    };
    host.enterHeaderFooter?.(request);
    return;
  }
  const caret: SemanticSelection = { anchor: hit.position, head: hit.position };
  host.setSelection(caret, hit.caret);
}
