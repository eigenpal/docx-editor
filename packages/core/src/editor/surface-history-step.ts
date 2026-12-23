// Undo and redo on the surface: the selection a step restores, and where the view goes.
//
// Separated from `paginated-surface.ts` so the composition root stays under its declared
// length. The surface hands in its state as closures; this module owns the selection history
// and the table caret that a table command records for it.

import {
  remapCellSelection,
  type CellSelection,
  type SemanticLayout,
  type SemanticSelection,
} from '@docx-editor.dev/core/layout';
import type { OoxmlPart } from '../store/package/ooxml-tree.ts';
import type { SelectionMark } from '../store/store/tree-store.ts';
import { DocumentSelectionHistory } from './document-selection-history.ts';
import {
  ReviewDecisionHistory,
  type ReviewDecisionSession,
  type ReviewDecisionHook,
} from './review-decision-history.ts';
import { selectionsEqual } from './dom-selection.ts';
import {
  bandsOnScreen,
  bodyBlockBands,
  createHistoryTableCaret,
  selectionStart,
} from './surface-history-reveal.ts';
import { errorOf } from './surface-commit-state.ts';
import type { ContentScrollOptions } from './surface-content-scroll.ts';

type Direction = 'undo' | 'redo';

/** The pointer intent of a group member, so its selection survives its own undo and redo. */
interface DrawingMemberIntent {
  readonly drawingNodeId: string;
  readonly memberNodeId?: string | null;
}

export interface SurfaceHistoryStepDeps {
  /** The undo history owner: the collaboration session when there is one, else the session. */
  readonly owner: object | undefined;
  readonly session: ReviewDecisionSession;
  readonly reviewDecisions: ReviewDecisionHook | undefined;
  revision(): number;
  selection(): SemanticSelection;
  cellSelection(): CellSelection | null;
  partOf(nodeId: string): OoxmlPart | undefined;
  defaultPart(): OoxmlPart;
  selectedDrawing(): string | null;
  promptBoundary(): string | undefined;
  drawingMember(): DrawingMemberIntent | null;
  /** Run the step on the store; `mark` is the local session's restored selection mark. */
  applyStep(direction: Direction): { changed: boolean; mark: SelectionMark | null };
  /** The selection a shared step was made from, carried across the text peers changed. */
  carriedSelection(direction: Direction): SemanticSelection | null;
  reportEdit(): void;
  withoutCaretView(run: () => void): void;
  /** False when the mark is in another story, and the selection stayed where it was. */
  restoreSelection(mark: SemanticSelection | SelectionMark | null): boolean;
  editingLayout(): SemanticLayout;
  paragraphOrder(): readonly string[];
  setCellSelection(cells: CellSelection): void;
  retainPromptBoundary(id: string | undefined): void;
  selectDrawing(drawingNodeId: string, paragraphId: string): void;
  selectDrawingMember(memberNodeId: string): void;
  collapsedAt(position: SemanticSelection['head']): SemanticSelection;
  followCaretIntoView(force: boolean): void;
  /** Reveal the caret of an open header, footer, or note; false when none is open. */
  revealStoryCaret(): boolean;
  scroller(): HTMLElement | null;
  scale(): number;
  surfaceTop(scroller: HTMLElement): number;
  pagesLayer(): HTMLElement;
  scrollToContentY(top: number, height: number, options?: ContentScrollOptions): boolean;
}

export function createSurfaceHistoryStep(deps: SurfaceHistoryStepDeps) {
  const historyTable = createHistoryTableCaret({
    revision: deps.revision,
    selection: deps.selection,
    partOf: deps.partOf,
    defaultPart: deps.defaultPart,
  });
  const documentSelectionHistory = new DocumentSelectionHistory(
    deps.owner,
    () => historyTable.caret() ?? deps.selection(),
    () => deps.partOf(deps.selection().head.paragraphId) ?? deps.defaultPart(),
    deps.revision,
    deps.selectedDrawing,
    deps.promptBoundary,
    () => (historyTable.caret() ? null : deps.cellSelection()),
    () => historyTable.caret() !== null
  );

  const reviewDecisionHistory = new ReviewDecisionHistory(
    deps.owner,
    deps.session,
    deps.reviewDecisions
  );
  /** Open a commit's place in the history. The returned function closes it. */
  function beginHistoryEntry(): () => void {
    const finishSelection = documentSelectionHistory.begin();
    const finishDecisions = reviewDecisionHistory.begin();
    return () => {
      finishSelection();
      finishDecisions();
    };
  }

  function moveDocumentHistory(direction: Direction): void {
    let mark: SelectionMark | null = null;
    const member = deps.drawingMember();
    const result = documentSelectionHistory.step(direction, () => {
      const step = reviewDecisionHistory.step(direction, () => deps.applyStep(direction));
      mark = step.mark;
      return step.changed;
    });
    if (!result.changed) return;
    // Restore the caret before propagating a host error so later keys land at the restored selection.
    const editError = errorOf(() => deps.reportEdit());
    // The restore below writes the selection without moving the view; `revealHistoryStep`
    // then decides whether the view moves.
    let inStory = true;
    deps.withoutCaretView(() => {
      inStory = restoreHistorySelection(result, mark, member, direction);
    });
    // A step in another story, such as a header edit undone from the body, leaves the view
    // where the reader has it. The reader's selection did not move, so there is nothing to show.
    if (inStory) revealHistoryStep(result.standsForEdit);
    if (editError) throw editError.value;
  }

  function restoreHistorySelection(
    result: ReturnType<DocumentSelectionHistory['step']>,
    mark: SelectionMark | null,
    member: DrawingMemberIntent | null,
    direction: Direction
  ): boolean {
    // A shared undo restores the selection its step was made from, carried across the text
    // peers changed since.
    const carried = result.standsForEdit ? null : deps.carriedSelection(direction);
    const inStory = deps.restoreSelection(carried ?? result.selection ?? mark);
    // A step made from selected cells selects the same cells again (`w:tc`, CT_Tc, ECMA-376
    // Part 1 §17.4.65), also one cell, whose text range alone reads back as text in the cell.
    // Only in the story being edited: a step from another story leaves its cells alone.
    const cells = result.selection && remapCellSelection(deps.editingLayout(), result.cells);
    if (cells && deps.paragraphOrder().includes(cells.text.head.paragraphId))
      deps.setCellSelection(cells);
    deps.retainPromptBoundary(result.outsidePromptId);
    // A chart or picture edit steps back with the object still selected, so the next undo,
    // the Chart pane, and the handles stay on it. `selectDrawing` refuses a drawing that the
    // step removed, and the caret then stays where the selection put it.
    if (!carried && result.selection && result.drawing) {
      deps.selectDrawing(result.drawing, result.selection.head.paragraphId);
      // A shape selected inside the group stays selected across its own undo and redo.
      if (member?.drawingNodeId === result.drawing && member.memberNodeId)
        deps.selectDrawingMember(member.memberNodeId);
    }
    return inStory;
  }

  /**
   * Keep the change of an undo or redo in view. A caret is followed, as after any edit. A
   * range, a cell selection, or the caret a table edit recorded at its table's start stands
   * for a block (a paragraph or a whole table): the view stays when any part of that block is
   * on screen, and otherwise shows the start of the block, not the far end of the selection.
   */
  function revealHistoryStep(standsForEdit: boolean): void {
    // The caret follower sits out while a header, footer, or note is open; the story reveals
    // its own caret, on the page the story is open on.
    if (deps.revealStoryCaret()) return;
    const selection = deps.selection();
    const collapsed = selectionsEqual(selection, deps.collapsedAt(selection.head));
    if (collapsed && !standsForEdit) {
      deps.followCaretIntoView(true);
      return;
    }
    const start = selectionStart(deps.paragraphOrder(), selection);
    const scroller = deps.scroller();
    const bands = bodyBlockBands(deps.editingLayout(), start.paragraphId);
    if (!scroller || bands.length === 0 || scroller.clientHeight <= 0) {
      deps.followCaretIntoView(true);
      return;
    }
    const onScreen = bandsOnScreen(bands, scroller, deps.scale(), deps.surfaceTop(scroller));
    if (onScreen) return;
    if (collapsed) {
      deps.followCaretIntoView(true);
      return;
    }
    // A range was never followed without focus: automation must not move the reader's view.
    const pagesLayer = deps.pagesLayer();
    const active = pagesLayer.ownerDocument.activeElement;
    if (active !== pagesLayer && !(active && pagesLayer.contains(active))) return;
    deps.scrollToContentY(bands[0]!.top, bands[0]!.height, { block: 'start' });
  }

  return {
    historyTable,
    documentSelectionHistory,
    reviewDecisionHistory,
    beginHistoryEntry,
    moveDocumentHistory,
  };
}
