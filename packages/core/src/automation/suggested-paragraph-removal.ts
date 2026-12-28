// Paragraph removal by an untracked runtime while the editor is suggesting.
//
// `deleteBlock` takes a paragraph out of the tree and leaves nothing to review. So the paragraph
// stays and its content and mark are struck: the runs go inside `w:del` (CT_RunTrackChange,
// ECMA-376 Part 1 §17.13.5.14) and the mark takes a `w:del` in `w:pPr/w:rPr` (CT_TrackChange,
// §17.13.5.15). Accept removes the paragraph, and Reject restores it.
//
// A paragraph the suggesting author proposed holds no decision for a reviewer. It leaves at once,
// as their own pending text does.
import { findNode } from '../store/package/ooxml-edit.ts';
import type { OoxmlParagraphNode, OoxmlPart } from '../store/package/ooxml-tree.ts';
import { retractedLengthOf } from '../store/store/tree-op-retraction.ts';
import {
  isOwnPendingParagraph,
  paragraphMarkRevisionOf,
  retractsOwnParagraphMark,
} from '../store/store/tree-op-tracked-marks.ts';
import type { TreeDocOp } from '../store/store/tree-ops.ts';
import type { RevisionAttributionInput } from '../store/store/tree-op-types.ts';
import type { AutomationError } from './protocol.ts';
import type { AutomationStoryReads } from './reads.ts';
import {
  areSiblingParagraphs,
  markStrikeRefusal,
  nextSiblingParagraph,
  previousSiblingParagraph,
  type StruckPiece,
} from './tracked-paragraph-marks.ts';

/** One paragraph of a suggested removal, and what the removal takes of it. */
export interface SuggestedRemovalPiece extends StruckPiece {
  readonly paragraphId: string;
  /**
   * - `keep`: only the text goes.
   * - `strike`: the mark goes too, and refuses where Accept could not join the paragraph cleanly.
   * - `whole`: as `strike`, and the author's own pending paragraph leaves at once.
   */
  readonly mark: 'keep' | 'strike' | 'whole';
}

type SuggestedRemoval =
  | { readonly ok: true; readonly ops: readonly TreeDocOp[] }
  | { readonly ok: false; readonly error: AutomationError };

/** No paragraph follows in the container, so there is no mark that a reviewer can remove. */
export const NO_NEXT_PARAGRAPH: AutomationError = {
  code: 'unsupported-capability',
  message: 'a tracked paragraph deletion needs a next paragraph in the same container',
  detail: 'edit.tracked-structure-unsupported',
};

function paragraphOf(part: OoxmlPart, id: string): OoxmlParagraphNode | null {
  const node = findNode(part, id);
  return node?.kind === 'paragraph' ? node : null;
}

/** The ops that suggest a removal, for pieces in reading order. */
export function suggestedRemovalOps(
  part: OoxmlPart,
  pieces: readonly SuggestedRemovalPiece[],
  revision: RevisionAttributionInput
): SuggestedRemoval {
  const texts: TreeDocOp[] = [];
  const withdrawn: TreeDocOp[] = [];
  const marks: TreeDocOp[] = [];
  for (const { mark, paragraphId, ...piece } of pieces) {
    const paragraph = mark === 'keep' ? null : paragraphOf(part, paragraphId);
    if (mark === 'whole' && paragraph && isOwnPendingParagraph(paragraph, revision.author)) {
      withdrawn.push({ op: 'deleteBlock', blockId: paragraphId });
      continue;
    }
    const error = mark === 'keep' ? null : markStrikeRefusal(part, paragraphId, piece);
    if (error) return { ok: false, error };
    if (piece.end > piece.start) texts.push({ op: 'deleteText', paragraphId, ...piece, revision });
    // A mark that another author struck keeps their name, as their struck text does.
    if (paragraph && !paragraphMarkRevisionOf(paragraph, 'del'))
      marks.push({ op: 'setParagraphMarkRevision', paragraphId, kind: 'del', revision });
  }
  // Text first: a mark between two text deletions makes the store walk the part again for the
  // next revision id. The last mark goes first, because a break the author proposed joins its
  // paragraph to the next one, and an earlier mark must still find that next paragraph.
  return { ok: true, ops: [...texts, ...withdrawn, ...marks.reverse()] };
}

/**
 * The ops that suggest the removal of a range across paragraphs: from `start` in the first one to
 * `end` in the last one, which keeps its mark. The paragraphs between them go whole.
 */
export function suggestedRangeRemoval(
  reads: Pick<AutomationStoryReads, 'part' | 'rawText'>,
  ids: readonly string[],
  start: number,
  end: number,
  revision: RevisionAttributionInput
): SuggestedRemoval {
  // The store's own refusal for a join across a table cell or a content control.
  if (!areSiblingParagraphs(reads.part, ids))
    return {
      ok: false,
      error: {
        code: 'transaction-refused',
        message: 'a range across paragraphs needs them in one container',
        detail: 'not-adjacent-siblings',
      },
    };
  const last = ids.length - 1;
  const pieces = ids.map((paragraphId, index): SuggestedRemovalPiece => {
    if (index === last) return { paragraphId, start: 0, end, continuesBefore: true, mark: 'keep' };
    const length = (reads.rawText(paragraphId) ?? '').length;
    // From its start, the first paragraph goes whole too, and so do its content controls.
    return index === 0
      ? {
          ...wholeParagraph(paragraphId, length),
          start,
          continuesBefore: start === 0,
          mark: 'strike',
        }
      : { ...wholeParagraph(paragraphId, length), mark: 'whole' };
  });
  return suggestedRemovalOps(reads.part, pieces, revision);
}

/** A whole paragraph, as a piece of a deletion that goes on across the marks around it. */
export const wholeParagraph = (paragraphId: string, length: number) =>
  ({ paragraphId, start: 0, end: length, continuesBefore: true, continuesAfter: true }) as const;

/** The ops that suggest the deletion of one paragraph, and the other paragraph they change. */
export function suggestedParagraphDeletion(
  part: OoxmlPart,
  paragraphId: string,
  length: number,
  revision: RevisionAttributionInput
): SuggestedRemoval & { readonly alsoChanges?: string } {
  const piece = wholeParagraph(paragraphId, length);
  const paragraph = paragraphOf(part, paragraphId);
  if (paragraph && !isOwnPendingParagraph(paragraph, revision.author)) {
    // The author's break made this paragraph, and everything in it is theirs. Taking the break
    // back restores the paragraph it cut, with the original mark.
    const previous = previousSiblingParagraph(part, paragraphId);
    if (
      previous &&
      retractsOwnParagraphMark(previous, revision.author) &&
      retractedLengthOf(paragraph, 0, length, revision.author) === length
    ) {
      const taken = suggestedRemovalOps(part, [{ ...piece, mark: 'keep' }], revision);
      if (!taken.ok) return taken;
      return {
        ok: true,
        ops: [
          ...taken.ops,
          { op: 'setParagraphMarkRevision', paragraphId: previous.id, kind: 'del', revision },
        ],
        alsoChanges: previous.id,
      };
    }
    if (!nextSiblingParagraph(part, paragraphId)) return { ok: false, error: NO_NEXT_PARAGRAPH };
  }
  return suggestedRemovalOps(part, [{ ...piece, mark: 'whole' }], revision);
}
