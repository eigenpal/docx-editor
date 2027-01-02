// The selection a picture insert replaces, for the surface image lane (`surface-image-ops.ts`).
//
// A picture replaces a selected range as typed text does: the range's deletion ops and the
// picture commit in one transaction. A cell rectangle replaces its first cell, and suggesting
// mode strikes the range and puts the picture after it.

import type { StoryScope, TreeDocOp } from '@docx-editor.dev/core/store';
import type { OoxmlPart } from '../store/package/ooxml-tree.ts';
import type { SurfaceEditingMode } from './paginated-surface-contract.ts';
import { caretInPrompt, promptStartsAt, rangeReachesPrompt } from './surface-prompt-deletion.ts';
import type { RangeDeletionPlan } from './surface-selection-ops.ts';

type Position = { readonly paragraphId: string; readonly offset: number };

/** What the picture replacement reads from its surface. */
export interface PictureReplacementDeps {
  readonly selection: () => { readonly anchor: Position; readonly head: Position };
  /** Whether a cell rectangle is selected. */
  readonly cellSelected: () => boolean;
  readonly clearCellSelection: () => void;
  readonly editingMode: () => SurfaceEditingMode;
  /** The typing plan for the selection, which builds the range's deletion ops. */
  readonly typingSelectionPlan: () => RangeDeletionPlan & { readonly outsidePromptId?: string };
  readonly orderedRange: () => { readonly from: Position; readonly to: Position };
  readonly trackedOps: (ops: readonly TreeDocOp[], date: string) => TreeDocOp[];
  readonly partOf: (paragraphId: string) => OoxmlPart | null;
  readonly collaborationGate: (ops: readonly TreeDocOp[], scope: StoryScope) => string | null;
  /** Plans a range past the opening prefix from the store order when it can. */
  readonly storeOrderedEdit?: <T>(run: () => T) => T;
}

/** The `selectionReplacement`, `clearCellSelection`, and `collaborationGate` image lane deps. */
export function pictureSelectionReplacement(deps: PictureReplacementDeps) {
  return {
    // A caret outside a prompt builds no plan, so a toolbar dry run never flushes queued typing.
    selectionReplacement: (date: string) =>
      deps.storeOrderedEdit
        ? deps.storeOrderedEdit(() => selectionReplacement(date))
        : selectionReplacement(date),
    clearCellSelection: () => {
      if (deps.cellSelected()) deps.clearCellSelection();
    },
    collaborationGate: deps.collaborationGate,
  };

  function selectionReplacement(date: string) {
    const { anchor, head } = deps.selection();
    const collapsed = anchor.paragraphId === head.paragraphId && anchor.offset === head.offset;
    const cells = deps.cellSelected();
    // A suggested picture in a prompt strikes the whole prompt, as suggested text does.
    const strikesPrompt =
      deps.editingMode() === 'suggest' && caretInPrompt(deps.partOf(head.paragraphId), head);
    if (collapsed && !cells && !strikesPrompt) return null;
    const plan = deps.typingSelectionPlan();
    if (plan.ops.length === 0) return null;
    const at = plan.replaceAt ?? plan.collapseTo;
    // A picture cannot take a prompt's place (`w:showingPlcHdr`, ECMA-376 Part 1, 17.5.2.39),
    // so a range that reaches one refuses. A prompt the range ends in from outside keeps the
    // picture before it, as typing does.
    const { from, to } = deps.orderedRange();
    if (
      deps.editingMode() !== 'suggest' &&
      !cells &&
      rangeReachesPrompt(deps.partOf, from, to, plan.outsidePromptId)
    )
      return { ops: [], at, refusal: 'replaces-prompt' };
    // A range that ends in a prompt, or where one starts, keeps the picture before it.
    const before =
      plan.outsidePromptId !== undefined ||
      (!cells && promptStartsAt(deps.partOf(to.paragraphId), to));
    const ops = deps.trackedOps(plan.ops as readonly TreeDocOp[], date);
    return { ops, at, ...(before ? { bias: 'left' as const } : {}) };
  }
}
