import { BREAK, paragraphContentFlags } from '../store/package/paragraph-content-flags.ts';
import type { SemanticPosition } from '../layout/semantic-interaction.ts';
import type { SemanticLayout } from '../layout/semantic-records.ts';
import { openingBreakPosition, pastLeadingBreaks } from '../layout/paragraph-start-page.ts';
import { unplacedBreakOffset } from '../layout/unplaced-break-offset.ts';
import { fieldCodesCanReach, nestedFieldCodesCanReach } from '../layout/field-code-reach.ts';
import { insideFieldCodesProven } from '../layout/field-code-hidden-target.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import type { SurfaceNavigation } from './surface-navigation.ts';
import { bodyBlockIndexOf, bodyBlocksOf } from './resolver-glyph-font-families.ts';
import { completeProgressiveOpen, progressiveOpenPending } from './surface-progressive-open.ts';
import { fieldCodeViewOf } from './surface-paragraph-placement.ts';

/**
 * Resolve the edit position before the next key, even if the opening prefix ends
 * at the break or before its paragraph. Use the same w:br (CT_Br, ECMA-376 Part 1
 * §17.3.3.1) offsets as generated bookmarks. Never guess a route through a table
 * or another story. The reveal still waits for the destination's actual geometry.
 * Null when the opening proves that layout draws no part of the paragraph: a jump
 * there is refused, as it is after the complete layout.
 */
export function navigationTarget(
  surface: PaginatedSurface,
  layout: SemanticLayout,
  at: SemanticPosition
): SemanticPosition | null {
  if (!progressiveOpenPending(surface)) return pastLeadingBreaks(layout.pages, at);
  const exact = () => {
    completeProgressiveOpen(surface);
    return pastLeadingBreaks(surface.layout().pages, at);
  };
  const { session } = surface;
  const blocks = bodyBlocksOf(session);
  const first = bodyBlockIndexOf(session, { id: at.paragraphId });
  const view = fieldCodeViewOf(surface.paragraphPlaced);
  // Field codes (w:instrText, CT_Text, §17.16.23) between w:fldChar begin and
  // separate (CT_FldChar, §17.16.18) can hold paragraph marks. Layout then
  // removes or joins those paragraphs, even after a prefix shows them.
  if (
    first >= 0
      ? fieldCodesCanReach(blocks, first, view)
      : nestedFieldCodesCanReach(session.part(), at.paragraphId, view)
  ) {
    // A paragraph wholly inside one closed field's codes has no fragment. Layout's own
    // block list proves that without the remaining pages. Other shapes need the pages.
    if (view && insideFieldCodesProven(at.paragraphId, view)) return null;
    return exact();
  }
  const resolved = openingBreakPosition(layout.pages, at);
  if (resolved) return resolved;
  if (first < 0) return at;
  for (let i = first; i < blocks.length; i++) {
    const block = blocks[i]!;
    if (i > first && fieldCodesCanReach(blocks, i, view)) return exact();
    // A jump can advance only across actual page or column breaks. Keep a
    // directly named caption even if its field or mark needs layout. After
    // crossing a break, a split field can put the result in another paragraph.
    if (i === first && !(paragraphContentFlags(block) & BREAK)) return at;
    const offset =
      block.kind === 'paragraph'
        ? unplacedBreakOffset(
            block,
            i === first ? blocks[i - 1] : undefined,
            session.stylesRoot(),
            session.settingsRoot()
          )
        : undefined;
    // A bookmark after a final break may select the mark on the next page.
    if (offset === undefined || (i === first && offset === null && at.offset > 0)) {
      // A w:tbl (CT_Tbl, §17.4.37) after a break may have cells in
      // different flows. Resolve ambiguous cases before accepting a key.
      return exact();
    }
    if (offset === null) continue;
    if (i === first && offset <= at.offset) return at;
    return { paragraphId: block.id, offset };
  }
  return at;
}

/**
 * {@link navigationTarget} for a caller that always places the caret. A paragraph that
 * layout leaves out keeps the requested position, as after the complete layout.
 */
export function navigationTextStart(
  surface: PaginatedSurface,
  layout: SemanticLayout,
  at: SemanticPosition
): SemanticPosition {
  return navigationTarget(surface, layout, at) ?? at;
}

/** Jump to the {@link navigationTarget} of `at`. False when layout draws no part of it. */
export function goToTextStart(
  surface: PaginatedSurface,
  layout: SemanticLayout,
  at: SemanticPosition,
  options?: Parameters<SurfaceNavigation['goToPosition']>[1]
): boolean | 'shown' {
  const start = navigationTarget(surface, layout, at);
  return start ? surface.navigation.goToPosition(start, options) : false;
}
