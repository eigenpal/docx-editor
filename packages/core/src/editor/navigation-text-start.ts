import { BREAK, paragraphContentFlags } from '../store/package/paragraph-content-flags.ts';
import type { SemanticPosition } from '../layout/semantic-interaction.ts';
import type { SemanticLayout } from '../layout/semantic-records.ts';
import { openingBreakPosition, pastLeadingBreaks } from '../layout/paragraph-start-page.ts';
import { unplacedBreakOffset } from '../layout/unplaced-break-offset.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import { bodyBlockIndexOf, bodyBlocksOf } from './resolver-glyph-font-families.ts';
import { completeProgressiveOpen, progressiveOpenPending } from './surface-progressive-open.ts';

/**
 * Resolve the edit position before the next key, even if the opening prefix ends
 * at the break or before its paragraph. Use the same w:br (CT_Br, ECMA-376 Part 1
 * §17.3.3.1) offsets as generated bookmarks. Never guess a route through a table
 * or another story. The reveal still waits for the destination's actual geometry.
 */
export function navigationTextStart(
  surface: PaginatedSurface,
  layout: SemanticLayout,
  at: SemanticPosition
): SemanticPosition {
  if (!progressiveOpenPending(surface)) return pastLeadingBreaks(layout.pages, at);
  const resolved = openingBreakPosition(layout.pages, at);
  if (resolved) return resolved;
  const { session } = surface;
  const blocks = bodyBlocksOf(session);
  const first = bodyBlockIndexOf(session, { id: at.paragraphId });
  if (first < 0) return at;
  for (let i = first; i < blocks.length; i++) {
    const block = blocks[i]!;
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
      completeProgressiveOpen(surface);
      return pastLeadingBreaks(surface.layout().pages, at);
    }
    if (offset === null) continue;
    if (i === first && offset <= at.offset) return at;
    return { paragraphId: block.id, offset };
  }
  return at;
}
