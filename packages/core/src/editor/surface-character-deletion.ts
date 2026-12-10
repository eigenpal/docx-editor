// Backspace and Delete of one character, and the caret after a word deletion
// (paginated-surface seam).
//
// Removed content closes up. A tracked deletion keeps the content as struck text or a struck
// paragraph mark, and content that was already deleted stays too. Backspace always lands
// before the reach, so it walks over kept content on its own. Delete moves the caret past the
// kept content, so the next Delete reaches the next live character.

import { characterReach } from '../layout/grapheme.ts';
import type { SemanticPosition, SemanticSelection } from '@docx-editor.dev/core/layout';
import {
  findNode,
  paragraphTextOf,
  type OoxmlPart,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import { paragraphMarkDeleted } from '../layout/revision-visibility.ts';
import type { SurfaceCommitOptions } from './surface-commit-state.ts';
import { collapsedAt } from './surface-selection-ops.ts';

type Direction = 'backward' | 'forward';
type Armed = SurfaceCommitOptions['rearmPending'];

/** What the deletion lane borrows from the mount closure. `R` is the store's apply result. */
export interface SurfaceCharacterDeletionDeps<R> {
  /** Paragraph text in caret offsets, as the layout reads it. */
  textOf(paragraphId: string): string;
  /** The story part that holds a paragraph. */
  partOf(paragraphId: string): OoxmlPart | null;
  /** Applies `ops` with the selection mark, and with `caret` as the redo caret when named. */
  applyOps(ops: readonly TreeDocOp[], caret?: SemanticPosition): R;
  /** Whether edits are tracked: suggesting mode with an author. */
  tracking(): boolean;
  /** Whether two paragraphs sit in different table cells. */
  crossesTableCell(first: string, second: string): boolean;
  /** Moves the caret without an edit. */
  select(selection: SemanticSelection): void;
  commit(
    run: () => R,
    after: (() => SemanticSelection) | undefined,
    options: SurfaceCommitOptions
  ): void;
}

export function createSurfaceCharacterDeletion<R>(deps: SurfaceCharacterDeletionDeps<R>) {
  function nodeOf(paragraphId: string) {
    const part = deps.partOf(paragraphId);
    return part ? findNode(part, paragraphId) : null;
  }

  /** The paragraph's length in the store. The layout is not rebuilt until after the commit. */
  function lengthOf(paragraphId: string): number | null {
    const part = deps.partOf(paragraphId);
    return part ? (paragraphTextOf(part, paragraphId)?.length ?? null) : null;
  }

  /**
   * Commits ops that delete `position.offset` to `end` forward. The caret goes past the part
   * of the reach that the paragraph still holds, or to `stay` when it holds none. A tracked
   * deletion keeps the characters (ECMA-376 Part 1, 17.13.5.14 del, `CT_RunTrackChange`).
   */
  function commitForward(
    ops: readonly TreeDocOp[],
    position: SemanticPosition,
    end: number,
    options: SurfaceCommitOptions,
    stay = position
  ): void {
    let before: number | null = null;
    deps.commit(
      () => {
        // Read inside the commit, after buffered typing has landed.
        before = lengthOf(position.paragraphId);
        return deps.applyOps(ops);
      },
      () => {
        const after = lengthOf(position.paragraphId);
        if (before === null || after === null) return collapsedAt(stay);
        const reach = end - position.offset;
        // Removed characters close up, so the reach minus the removed length stays in the
        // paragraph, on text that is struck or was already deleted.
        const kept = Math.max(0, Math.min(reach, reach - (before - after)));
        return collapsedAt(kept > 0 ? { ...position, offset: position.offset + kept } : stay);
      },
      options
    );
  }

  return {
    /** One Backspace or Delete at `position`. A forward caret falls back to `stay`. */
    deleteCharacter(
      position: SemanticPosition,
      direction: Direction,
      armed: Armed,
      stay?: SemanticPosition
    ): void {
      const text = deps.textOf(position.paragraphId);
      const { start, end } = characterReach(text, position.offset, direction);
      const ops: TreeDocOp[] = [
        { op: 'deleteText', paragraphId: position.paragraphId, start, end },
      ];
      const options = { rearmPending: armed, deleteDirection: direction };
      if (direction === 'forward') return commitForward(ops, position, end, options, stay);
      const target = { ...position, offset: start };
      deps.commit(
        () => deps.applyOps(ops, target),
        () => collapsedAt(target),
        options
      );
    },

    /** Ctrl+Backspace or Ctrl+Delete of `start` to `end`. The caret lands as for one character. */
    commitWord(
      paragraphId: string,
      start: number,
      end: number,
      direction: Direction,
      armed: Armed
    ): void {
      const ops: TreeDocOp[] = [{ op: 'deleteText', paragraphId, start, end }];
      const options = { rearmPending: armed };
      if (direction === 'forward') {
        return commitForward(ops, { paragraphId, offset: start }, end, options);
      }
      const target = { paragraphId, offset: start };
      deps.commit(
        () => deps.applyOps(ops),
        () => collapsedAt(target),
        options
      );
    },

    /**
     * Backspace or Delete across the mark that ends `first`, toward `second`, in suggesting
     * mode. A mark that is already deleted or moved away (ECMA-376 Part 1, 17.13.5.15 del and
     * 17.13.5.21 moveFrom, both `CT_TrackChange`) is stepped over, as deleted text is, instead
     * of deleted again under a new author. The caret moves to `landing`, or stays when the
     * mark ends a table cell. Returns false when the mark is live and the key deletes it.
     */
    stepOverStruckMark(first: string, second: string, landing: SemanticPosition): boolean {
      const paragraph = deps.tracking() ? nodeOf(first) : null;
      if (!paragraph || !paragraphMarkDeleted(paragraph)) return false;
      if (!deps.crossesTableCell(first, second)) deps.select(collapsedAt(landing));
      return true;
    },

    /**
     * The caret after Delete at the end of `position`'s paragraph. A join closes up and the
     * caret stays: the join removes `nextId`, which is how this tells the two apart. A tracked
     * deletion keeps both paragraphs and strikes the mark, so the caret moves to the next one.
     */
    pastKeptMark(position: SemanticPosition, nextId: string): SemanticPosition {
      const paragraph = nodeOf(position.paragraphId);
      return paragraph && paragraphMarkDeleted(paragraph) && nodeOf(nextId)
        ? { paragraphId: nextId, offset: 0 }
        : position;
    },
  };
}
