// Header/footer lifecycle + page-field commits for the paginated surface.
//
// Keeps package-level furniture ops and allowlisted field insertion off the composition
// root so paginated-surface stays under the max-lines budget.

import type { TreeApplyResult } from '@docx-editor.dev/core/binding';
import type { SemanticSelection } from '@docx-editor.dev/core/layout';
import type { TreeDocOp } from '@docx-editor.dev/core/store';
import type { FurnitureCreateOp, SurfaceLifecycleOp } from './surface-hf-editing.ts';

export function createHeaderFooterOps(deps: {
  applyOps: (
    ops: readonly TreeDocOp[],
    before?: { paragraphId: string; start: number; end: number } | null,
    after?: { paragraphId: string; start: number; end: number } | null
  ) => TreeApplyResult;
  commit: (
    run: () => TreeApplyResult | boolean,
    selectionAfter?: () => SemanticSelection | null
  ) => void;
  deleteSelectionOps: () => readonly TreeDocOp[];
  /**
   * The removal ops AND the position they leave to insert at.
   *
   * `orderedStart()` is not that position: a plan that takes a table with it removes the
   * paragraph the range started in, and an op naming a paragraph the same transaction
   * deleted vetoes all of it.
   */
  deleteSelectionPlan: () => {
    readonly ops: readonly TreeDocOp[];
    readonly collapseTo: { paragraphId: string; offset: number };
    readonly replaceAt?: { paragraphId: string; offset: number };
  };
  orderedStart: () => { paragraphId: string; offset: number };
  selectionMark: () => { paragraphId: string; start: number; end: number } | null;
  collapsedAt: (pos: { paragraphId: string; offset: number }) => SemanticSelection;
  isHeaderFooterOpen: () => boolean;
  /** The part an options change creates so the open header or footer keeps a story to edit. */
  furnitureOptionsFollowUp?: (
    op: Extract<SurfaceLifecycleOp, { op: 'setSectionFurnitureOptions' }>
  ) => FurnitureCreateOp | null;
  lastRejection: () => string | null;
}): {
  applyHeaderFooterLifecycle: (
    op: SurfaceLifecycleOp
  ) => { readonly ok: true } | { readonly ok: false; readonly reason: string };
  insertPageField: (field: 'PAGE' | 'NUMPAGES' | 'SECTIONPAGES' | 'PAGE_X_OF_Y') => boolean;
} {
  return {
    applyHeaderFooterLifecycle(op) {
      let refused: string | null = null;
      // Different first page or Different odd and even pages, turned on or off while a header
      // or footer is open, can make the page being edited show a type with no story
      // (`w:titlePg`, CT_OnOff, ECMA-376 Part 1 §17.10.6; `w:evenAndOddHeaders`, §17.10.1).
      // Its empty part is created in the same commit, so both writes share the commit's
      // history group: the band moves into the new part, and one undo restores both.
      const followUp =
        op.op === 'setSectionFurnitureOptions' ? deps.furnitureOptionsFollowUp?.(op) : null;
      deps.commit(() => {
        const result = deps.applyOps([op]);
        if (result.rejected) {
          refused = String(result.reason ?? 'rejected');
          return result;
        }
        if (!followUp) return result;
        // The options write stands when the create is refused: the band then stays where it
        // is, which is the state before this change.
        const created = deps.applyOps([followUp]);
        return created.rejected ? result : created;
      });
      return refused ? { ok: false as const, reason: refused } : { ok: true as const };
    },

    insertPageField(field) {
      if (!deps.isHeaderFooterOpen()) return false;
      // The plan's `replaceAt`, never the range start: in suggesting mode the struck words
      // stay and the field belongs after them, and a deletion that takes a block with it
      // leaves no paragraph at the start to insert into — one refused op vetoes the whole
      // transaction, so the field did not appear AND the deletion did not happen.
      const plan = deps.deleteSelectionPlan();
      const start = plan.replaceAt ?? plan.collapseTo;
      deps.commit(
        () =>
          deps.applyOps(
            [
              ...plan.ops,
              {
                op: 'insertPageField',
                paragraphId: start.paragraphId,
                offset: start.offset,
                field,
              },
            ],
            deps.selectionMark()
          ),
        () =>
          deps.collapsedAt({
            paragraphId: start.paragraphId,
            offset: start.offset + (field === 'PAGE_X_OF_Y' ? 1 + ' of '.length + 1 : 1),
          })
      );
      return deps.lastRejection() === null;
    },
  };
}
