// Ctrl+Backspace and Ctrl+Delete: delete from the caret to the next word boundary
// (paginated-surface seam).
//
// A selection goes first, as it does for every deleting key, except a selected prompt, which a
// word deletion leaves as it is. A caret already at a boundary deletes one character instead.
// A word that reaches a prompt or an atomic control is that lane's to answer
// (`deleteAtomicControl`), so the word walk never takes part of one.

import {
  wordBoundary,
  type SemanticLayout,
  type SemanticSelection,
} from '@docx-editor.dev/core/layout';
import { wordMotionBoundaries } from '../layout/word-navigation-boundaries.ts';

type Direction = 'backward' | 'forward';
export type WordDeletionCommand = 'deleteWordBackward' | 'deleteWordForward';

/** What the word lane borrows from the mount closure. Mutable state arrives as a getter. */
export interface SurfaceWordDeletionDeps {
  pending?(command: WordDeletionCommand, replay: () => void): boolean;
  selection(): SemanticSelection;
  /** Lays out the rest of the body when the word stops of this w:p need it. */
  settle?(paragraphId: string): void;
  layout(): SemanticLayout;
  textOf(paragraphId: string): string;
  /** A form field's own word boundary, when the caret is in one. */
  fieldBoundary():
    | ((text: string, offset: number, direction: -1 | 1, stops: ReadonlySet<number>) => number)
    | undefined;
  /** The selection is exactly one prompt, which a word deletion leaves as it is. */
  promptIsSelected(): boolean;
  /** Deletes a non-empty selection; false when there is none. */
  deleteSelection(): boolean;
  deleteCharacter(direction: Direction): void;
  /** The prompt and atomic-control lane for a word ending at `reach`; true when it acted. */
  deleteAtomicControl(direction: Direction, reach: number): boolean;
  /** Commits the deletion of `start` to `end`, a word before or after the caret. */
  commitWord(paragraphId: string, start: number, end: number, direction: Direction): void;
}

export function wordDeletionTarget(
  layout: SemanticLayout,
  head: SemanticSelection['head'],
  text: string,
  backward: boolean,
  boundary: NonNullable<ReturnType<SurfaceWordDeletionDeps['fieldBoundary']>> = wordBoundary
) {
  return boundary(
    text,
    head.offset,
    backward ? -1 : 1,
    wordMotionBoundaries(layout, head.paragraphId)
  );
}

export function createSurfaceWordDeletion(deps: SurfaceWordDeletionDeps): {
  deleteWord(direction: Direction): void;
} {
  function deleteWord(direction: Direction): void {
    const backward = direction === 'backward';
    if (
      deps.pending?.(backward ? 'deleteWordBackward' : 'deleteWordForward', () =>
        deleteWord(direction)
      )
    )
      return;
    if (deps.promptIsSelected() || deps.deleteSelection()) return;
    const head = deps.selection().head;
    deps.settle?.(head.paragraphId);
    // Keep the boundary of struck text, as in every other word walk.
    const target = wordDeletionTarget(
      deps.layout(),
      head,
      deps.textOf(head.paragraphId),
      backward,
      deps.fieldBoundary()
    );
    if (target === head.offset) return deps.deleteCharacter(direction);
    if (deps.deleteAtomicControl(direction, target)) return;
    const [start, end] = backward ? [target, head.offset] : [head.offset, target];
    deps.commitWord(head.paragraphId, start, end, direction);
  }
  return { deleteWord };
}
