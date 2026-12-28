import type { TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import { findNode } from '../store/package/ooxml-edit.ts';
import { isOwnPendingTableInsertion } from '../store/store/tree-op-table-pending-insertion.ts';
import { isOwnPendingParagraph } from '../store/store/tree-op-tracked-marks.ts';
import type { TreeDocOp } from '../store/store/tree-op-types.ts';
import { partOfNodeId } from './surface-scope.ts';
import { SUGGESTING_CELL_STRUCTURE_REFUSAL } from './table-cell-structure-plan.ts';
import { SUGGESTING_COLUMN_MOVE_REFUSAL } from './table-move-plan.ts';

export const SUGGESTING_CELL_SHIFT_REFUSAL =
  'suggesting cannot shift cells; stop suggesting to shift them, or delete whole rows or columns';

export const SUGGESTING_TABLE_MOVE_REFUSAL =
  'suggesting cannot move a table; stop suggesting to move it';

export const SUGGESTING_FORM_FIELD_VALUE_REFUSAL =
  'suggesting cannot change a form field checkbox or dropdown; stop suggesting to change it';

/**
 * A refresh rewrites the result of a TOC field (ECMA-376 Part 1, 17.16.5.68). The new rows have
 * no tracked form here, so suggesting refuses the refresh instead of writing it untracked.
 */
export const SUGGESTING_TOC_REFRESH_REFUSAL =
  'suggesting cannot refresh a table of contents; stop suggesting to refresh it';

/** A `w:tblHeader` change (17.4.49) needs a `w:trPrChange` record, which this edit cannot write. */
export const SUGGESTING_HEADER_ROW_REFUSAL =
  'suggesting cannot change header rows; stop suggesting to change them';

/** For a write that removes a table with other content. Delete Table marks the rows instead. */
export const SUGGESTING_TABLE_DELETE_REFUSAL =
  'this edit cannot suggest the removal of a table; delete the table on its own to suggest it';

/** For a write that takes a whole paragraph out. Suggesting strikes its text and mark instead. */
export const SUGGESTING_PARAGRAPH_DELETE_REFUSAL =
  'this edit cannot suggest the removal of a paragraph; stop suggesting to remove it';

/** For a write that replaces every block of a story and keeps none of them to review. */
export const SUGGESTING_STORY_REPLACE_REFUSAL =
  'suggesting cannot replace all the content at once; stop suggesting to replace it';

/** What the refusal needs to know about a block that an op removes or restructures. */
export interface SuggestingBlocks {
  isTable(blockId: string): boolean;
  /** Whether the author proposed the whole table or paragraph, so that its removal withdraws it. */
  isOwnProposal(blockId: string): boolean;
}

/**
 * Why the mode rules refuse automation ops now, or null when they allow them. `blocks` describes
 * the tree that the ops were planned against, when that is not the live document.
 */
export type AutomationWriteRefusal = (
  ops: readonly TreeDocOp[],
  packageEdits: boolean,
  blocks?: SuggestingBlocks
) => string | null;

/** {@link SuggestingBlocks} for a session, in whichever part of the package holds the block. */
export function suggestingBlocksIn(
  session: Pick<TreeDocxSessionView, 'currentPackage' | 'part' | 'storyParts'>,
  author: string | undefined
): SuggestingBlocks {
  const read = (blockId: string) => {
    const part = partOfNodeId(session, blockId);
    const block = part && findNode(part, blockId);
    return block ? { part, block } : null;
  };
  return {
    isTable: (blockId) => read(blockId)?.block.kind === 'table',
    isOwnProposal: (blockId) => {
      const found = author?.trim() ? read(blockId) : null;
      if (!found) return false;
      return found.block.kind === 'paragraph'
        ? isOwnPendingParagraph(found.block, author!)
        : isOwnPendingTableInsertion(found.part.root, blockId, author!);
    },
  };
}

/** Refuse structural writes that cannot create tracked changes. */
export function suggestingStructureRefusal(
  ops: readonly TreeDocOp[],
  blocks: SuggestingBlocks
): string | null {
  // Outright note removal deletes both its reference and body without a tracked change.
  // Strike the reference instead; accepting that strike removes the body.
  // Note conversion and property edits remain direct because they remove no content.
  if (ops.some((op) => op.op === 'deleteNote')) {
    return 'suggesting cannot delete a note outright; strike its reference to propose the deletion';
  }
  // Removing a control with its content has no tracked form either; refuse it the same way.
  const removesControl = (op: TreeDocOp) =>
    op.op === 'removeContentControl' && op.keepContent === false;
  if (ops.some(removesControl)) {
    return 'suggesting cannot remove a content control outright';
  }
  // Removing a table of contents has no tracked form either.
  if (ops.some((op) => op.op === 'removeToc')) {
    return 'suggesting cannot remove a table of contents outright';
  }
  // Cell merge and split track only inside the author's own proposed table, where the new
  // structure joins that insertion. Anywhere else, applying them would be untracked.
  const restructuresCells = (op: TreeDocOp) =>
    (op.op === 'mergeTableCells' || op.op === 'splitTableCell') &&
    !blocks.isOwnProposal(op.tableId);
  if (ops.some(restructuresCells)) return SUGGESTING_CELL_STRUCTURE_REFUSAL;
  // Shifting cells has no tracked form, so it is refused rather than written untracked.
  if (ops.some((op) => op.op === 'shiftTableCells')) return SUGGESTING_CELL_SHIFT_REFUSAL;
  // A table deletion is suggested as deletions of its rows (`table-delete-plan.ts`), and a
  // paragraph deletion as a strike of its text and its mark (`suggested-paragraph-removal.ts`).
  // An op that removes the node takes back the author's own proposal, and nothing else.
  for (const op of ops) {
    if (op.op !== 'deleteBlock' || blocks.isOwnProposal(op.blockId)) continue;
    return blocks.isTable(op.blockId)
      ? SUGGESTING_TABLE_DELETE_REFUSAL
      : SUGGESTING_PARAGRAPH_DELETE_REFUSAL;
  }
  if (ops.some((op) => op.op === 'replaceStoryBlocks')) return SUGGESTING_STORY_REPLACE_REFUSAL;
  if (ops.some((op) => op.op === 'moveTable')) return SUGGESTING_TABLE_MOVE_REFUSAL;
  // Columns have no tracked move: cell insertion and deletion marks cannot restate one.
  if (ops.some((op) => op.op === 'moveTableColumns')) return SUGGESTING_COLUMN_MOVE_REFUSAL;
  // A legacy checkbox or dropdown keeps its state in the field's `w:ffData`, which has no
  // tracked form. Refused rather than written untracked.
  if (ops.some((op) => op.op === 'setLegacyCheckbox' || op.op === 'setLegacyDropdown')) {
    return SUGGESTING_FORM_FIELD_VALUE_REFUSAL;
  }
  if (
    ops.some(
      (op) =>
        op.op === 'setTableProperties' &&
        (op.headerRowCount !== undefined || op.headerRowFlags !== undefined)
    )
  ) {
    return SUGGESTING_HEADER_ROW_REFUSAL;
  }
  return null;
}
