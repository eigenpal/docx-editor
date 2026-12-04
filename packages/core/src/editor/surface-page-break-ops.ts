// The ops of an inserted page break (paginated-surface seam, structure lane).
//
// A page break (`w:br w:type="page"`, CT_Br, ECMA-376 Part 1 §17.3.3.1, ST_BrType §17.18.4)
// goes in a paragraph of its own (§17.3.1.22) between the text before the caret and the text
// after it, in the same transaction (`insertPageBreak` with `ownParagraph`). The caret then
// starts the text after the break, on the next page (#2286).
//
// The break run and its paragraph mark take the caret formatting, so the break line has the
// height of the text around it.

import type { OoxmlProperty, TreeDocOp } from '@docx-editor.dev/core/store';
import type { SemanticPosition } from '@docx-editor.dev/core/layout';

/** The caret formatting for a break at the caret, as the composition root computes it. */
export interface SplitFace {
  readonly markProperties: readonly OoxmlProperty[];
}

/**
 * The page-break transaction with the caret formatting, and the same transaction without it.
 * A caller commits the first and falls back to the second when the store refuses it, as Enter
 * does: a refused format must not refuse the break.
 */
export function pageBreakOps(
  deletion: readonly TreeDocOp[],
  start: SemanticPosition,
  face: SplitFace | undefined
): { readonly withFace: TreeDocOp[]; readonly withoutFace: TreeDocOp[] } {
  const pageBreak: TreeDocOp = {
    op: 'insertPageBreak',
    paragraphId: start.paragraphId,
    offset: start.offset,
    ownParagraph: true,
  };
  const properties = face?.markProperties ?? [];
  return {
    withFace: [
      ...deletion,
      properties.length > 0 ? { ...pageBreak, runProperties: properties } : pageBreak,
    ],
    withoutFace: [...deletion, pageBreak],
  };
}
