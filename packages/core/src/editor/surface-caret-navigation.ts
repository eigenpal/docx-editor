import type { TreeDocxSessionView } from '../binding/tree-session-contract.ts';
import type {
  CellSelection,
  SemanticLayout,
  SemanticPosition,
  SemanticSelection,
  TextMeasurer,
  CaretGeometry,
} from '@docx-editor.dev/core/layout';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import type { createBodySelection } from './surface-body-selection.ts';
import type { createFormatBatch } from './surface-format-batch.ts';
import type { NoteOps } from './surface-note-ops.ts';
import type { CaretFollowMode } from './surface-caret-follow.ts';
import { pastEmptyTocPlaceholder } from './surface-toc-caret.ts';
import { lineEndSelection } from './line-end-selection.ts';
import { orderedRangeOf, collapsedAt } from './surface-selection-ops.ts';
import { leaveAtomicControl, navigatedSelection } from './surface-atomic-controls.ts';
import { paragraphTextFromLayout } from '../layout/semantic-interaction.ts';
import { moveReplacement } from './surface-format-positions.ts';
import {
  navigateInActiveScope,
  partOfNodeId,
  type HeaderFooterScopeBinding,
} from './surface-scope.ts';
import { collapseHorizontalSelection as collapseSelection } from './surface-selection-collapse.ts';
import { documentOrder } from '../layout/document-order.ts';
import { selectionsEqual } from './dom-selection.ts';

interface MotionHost {
  readonly session: TreeDocxSessionView;
  measurer(): TextMeasurer;
  readonly atomicNavigation: boolean;
  readonly column: { x: number | null };
  readonly bodySelection: Pick<
    ReturnType<typeof createBodySelection>,
    'pending' | 'order' | 'unplacedEndpoint'
  >;
  readonly formatBatch: Pick<
    ReturnType<typeof createFormatBatch>,
    'canMove' | 'preview' | 'moveInput' | 'editingInput'
  >;
  editingLayout(): SemanticLayout;
  selection(): SemanticSelection;
  completeOpening(): void;
  measureOpeningCaret(): void;
  flushPendingInputAndLayout(): void;
  paragraphOrder(): readonly string[];
  modelRange(): ReturnType<typeof orderedRangeOf>;
  setSelection(
    next: SemanticSelection,
    keepDesiredX: boolean,
    follow?: CaretFollowMode,
    pointerCaret?: CaretGeometry
  ): void;
  shown(position: SemanticPosition): SemanticPosition;
  active(): HeaderFooterScopeBinding | null;
  notes(): Pick<NoteOps, 'activeNoteScope' | 'setActiveNotePageIndex'> | null;
  noteScopeId(): string | null;
  lineId(): string | undefined;
  editing(): boolean;
  textOf(id: string): string;
  setCellSelection(next: CellSelection): void;
  refusesCaret(position: SemanticPosition): boolean;
  revealTravelledTo(position: SemanticPosition): void;
}

/** All keyboard movement uses the same layout as the painted caret. */
export function createCaretNavigation(host: MotionHost): PaginatedSurface['navigate'] {
  const {
    session,
    atomicNavigation,
    column,
    bodySelection,
    formatBatch,
    editingLayout,
    flushPendingInputAndLayout,
    paragraphOrder,
    modelRange,
    setSelection,
    noteScopeId,
    textOf,
    setCellSelection,
    refusesCaret,
    revealTravelledTo,
  } = host;
  return function navigate(command, extend = false) {
    const measurer = host.measurer();
    const collapse = !extend && (command === 'left' || command === 'right');
    // A replacement may have just split paragraphs. Bind the actual
    // endpoints the user sees, including the mark selected by Shift+End.
    // Repeating movement on a different line can cut an extra character.
    const horizontal =
      command === 'left' ||
      command === 'right' ||
      command === 'wordLeft' ||
      command === 'wordRight';
    const edit = formatBatch.editingInput(horizontal ? 'move' : 'read');
    if (edit) {
      const { layout, caret } = edit;
      const apply = (next: SemanticSelection) =>
        moveReplacement(formatBatch, edit, session, next, (live) =>
          setSelection(live, true, 'head')
        );
      if (collapse && !selectionsEqual(caret, collapsedAt(caret.head))) {
        const order = documentOrder(layout);
        const range = orderedRangeOf(layout, caret, order);
        column.x = null;
        if (apply(collapsedAt(collapseSelection(layout, range, order, command, measurer)))) return;
      } else {
        const moved = navigateInActiveScope(
          layout,
          caret.head,
          command,
          column.x,
          null,
          null,
          measurer
        );
        if (!moved) return;
        const edge =
          extend && command === 'lineEnd' && host.editing()
            ? lineEndSelection(edit.part, layout, caret.anchor, moved.position, (id) =>
                paragraphTextFromLayout(layout, id)
              )
            : null;
        // A rectangle needs the real cell addresses. Finish the edit below.
        if (edge?.kind !== 'cells') {
          const head = edge?.head ?? moved.position;
          column.x = moved.desiredX;
          if (apply({ head, anchor: extend ? caret.anchor : head })) return;
        }
      }
    }
    // A selection of the whole opening document can collapse to its start without layout.
    // Other moves beyond the prefix need caret stops. Left and Right at a single caret
    // can stop after its paragraph and its successor.
    if (command === 'documentEnd') host.completeOpening();
    else if (command !== 'documentStart') {
      if (bodySelection.pending()) {
        if (!collapse) host.completeOpening();
      } else if (bodySelection.unplacedEndpoint(collapse)) {
        if (command === 'left' || command === 'right') {
          host.measureOpeningCaret();
          if (bodySelection.unplacedEndpoint()) host.completeOpening();
        } else host.completeOpening();
      }
    }
    // Arrow keys move from the caret AFTER the typed text, over the layout
    // that includes it.
    const moving = formatBatch.canMove();
    if (!moving) flushPendingInputAndLayout();
    const visual = moving ? formatBatch.preview()!.layout : editingLayout();
    const selection = host.selection();
    if (
      collapse &&
      (selection.anchor.paragraphId !== selection.head.paragraphId ||
        selection.anchor.offset !== selection.head.offset)
    ) {
      // Collapse to the selected edge without taking another navigation step.
      const range = moving
        ? orderedRangeOf(visual, selection, bodySelection.order())
        : modelRange();
      column.x = null;
      const target = collapseSelection(visual, range, paragraphOrder(), command, measurer);
      // The visual start may be the right edge in a bidirectional paragraph.
      if (bodySelection.pending() && target === range.to) host.completeOpening();
      setSelection(collapsedAt(target), true);
      return;
    }
    const layout = visual;
    const origin = host.shown(selection.head);
    let moved = navigateInActiveScope(
      layout,
      origin,
      command,
      column.x,
      host.active(),
      noteScopeId(),
      measurer,
      host.lineId()
    );
    if (!moved) return;
    if (extend && command === 'lineEnd' && host.editing()) {
      const edge = lineEndSelection(
        partOfNodeId(session, moved.position.paragraphId),
        layout,
        selection.anchor,
        moved.position,
        textOf
      );
      if (edge?.kind === 'cells') return setCellSelection(edge.cells);
      if (edge?.kind === 'text') moved = { ...moved, position: edge.head, caret: undefined };
    }
    // The paint-only placeholder of an empty TOC takes no caret: the motion steps past it.
    // A jump (Ctrl+Home, Page Up, ...) repeated would land on it again, and so would a step
    // at the edge of the story, so those settle on the nearest position past it instead.
    if (refusesCaret(moved.position))
      moved = pastEmptyTocPlaceholder(moved, command, refusesCaret, (from, motion) =>
        navigateInActiveScope(
          layout,
          from.position,
          motion,
          from.desiredX,
          host.active(),
          noteScopeId(),
          measurer
        )
      );
    if (!moved) return;
    // Atomic navigation: a caret that landed INSIDE a locked inline control crosses it (or
    // takes its nearer edge) — for a Shift motion too, so the head selects the control whole
    // and Shift in the opposite direction shrinks it back to the anchor.
    if (atomicNavigation) {
      const crossed = leaveAtomicControl(layout, selection.head, moved.position);
      if (crossed !== moved.position) moved = { ...moved, position: crossed, caret: undefined };
    }
    column.x = moved.desiredX;
    const noteOps = host.notes();
    // Note continuations share one EditorScope across pages: retarget the visual
    // occurrence before selection/caret paint so the DOM host follows geometry.
    if (
      noteOps?.activeNoteScope() &&
      moved.pageIndex !== undefined &&
      Number.isInteger(moved.pageIndex)
    ) {
      noteOps.setActiveNotePageIndex(moved.pageIndex);
    }
    const anchor = extend ? host.shown(selection.anchor) : moved.position;
    const target = { anchor, head: moved.position };
    // A prompt is one unit for the caret: arrowing into it selects the whole
    // prompt rather than parking the caret inside text the first keystroke replaces, which
    // left the buffered keystrokes after it aimed past the end of the shortened paragraph.
    // `head` for EVERY navigation, extending or not. The end the reader is moving has to
    // stay visible, and the mirror cannot paint a selection whose head sits on a page
    // virtualization never built — a shift-extended jump showed nothing selected at all
    // until the view followed it. A plain move is collapsed, where `head` and `caret` mean
    // the same thing, EXCEPT when it lands on a prompt and ABSORBS it: that is a range the
    // reader never dragged, so it is revealed by its start, where the next keystroke goes.
    // An extended range takes a locked control whole, even from an anchor a host placed inside
    // it; a plain move absorbs only prompts, as `leaveAtomicControl` already moved it out.
    const step = !extend && (command === 'left' || command === 'right');
    const next = navigatedSelection(layout, origin, target, extend, atomicNavigation, step);
    const absorbed = !extend && !selectionsEqual(next, target);
    const before = selection;
    setSelection(next, true, absorbed ? 'none' : 'head', absorbed ? undefined : moved.caret);
    // Landed, like every other reveal here: a form field holding an invalid value refuses
    // the write and pins the caret where the reader has to fix it.
    const after = host.selection();
    if (absorbed && (after !== before || selectionsEqual(after, next))) {
      revealTravelledTo(after.anchor);
    }
  };
}
