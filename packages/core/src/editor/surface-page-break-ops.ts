// The ops of an inserted page break (paginated-surface seam, structure lane).
//
// A page break (`w:br w:type="page"`, CT_Br, ECMA-376 Part 1 §17.3.3.1, ST_BrType §17.18.4)
// also ends its paragraph (§17.3.1.22) in the same transaction. Kept in one paragraph, the
// mark and the empty rest of the line stayed on the earlier page, so the caret and the next
// typed or composed text stayed there too (#2286).
//
// The split comes FIRST, at the caret, so it is the same split Enter makes there and passes
// the same gates. The break then closes the head paragraph. At the end of a paragraph the new
// paragraph takes Enter's face: the caret run's formatting on its mark, and the style's
// `w:next` follower (§17.7.4.10).

import type { TreeDocOp } from '@docx-editor.dev/core/store';
import type { SemanticPosition } from '@docx-editor.dev/core/layout';

/** Enter's face for a split at the caret, as the composition root computes it. */
export interface SplitFace {
  readonly markOps: readonly TreeDocOp[];
  readonly tailStyleId?: string | null;
}

/**
 * The page-break transaction with Enter's face, and the same transaction without the mark
 * write. A caller commits the first and falls back to the second when the store refuses it,
 * as Enter does: a refused format must not refuse the break.
 */
export function pageBreakOps(
  deletion: readonly TreeDocOp[],
  start: SemanticPosition,
  bias: 'left' | undefined,
  face: SplitFace | undefined
): { readonly withFace: TreeDocOp[]; readonly withoutFace: TreeDocOp[] } {
  const split: TreeDocOp = {
    op: 'splitParagraph',
    paragraphId: start.paragraphId,
    offset: start.offset,
    ...(face?.tailStyleId !== undefined ? { tailStyleId: face.tailStyleId } : {}),
  };
  const pageBreak: TreeDocOp = {
    op: 'insertPageBreak',
    paragraphId: start.paragraphId,
    offset: start.offset,
    ...(bias ? { bias } : {}),
  };
  return {
    withFace: [...deletion, ...(face?.markOps ?? []), split, pageBreak],
    withoutFace: [...deletion, split, pageBreak],
  };
}
