// `w:pageBreakBefore` (ECMA-376 Part 1 §17.3.1.23): where a paragraph opens a page, and whether
// it keeps its space before there.

import type { OoxmlElement, OoxmlProperty } from '@docx-editor.dev/core/store';
import { hasCompatibilityRule } from './compatibility/compatibility-rules.ts';
import { paragraphAutoSpacingSides, paragraphBreaksBefore } from './paragraph-style.ts';
import { markIgnoresPageBreakBefore } from './section-mark-break.ts';

/** A section's blocks, and the IDs of its floating tables. */
interface SectionBlocks {
  readonly blocks: readonly (
    | { readonly kind: 'paragraph' }
    | { readonly kind: 'table'; readonly table: OoxmlElement }
  )[];
  readonly floatingTables: ReadonlyMap<string, unknown>;
}

interface BreakingParagraph {
  readonly paragraph: OoxmlElement;
  readonly props: readonly OoxmlProperty[];
}

/**
 * The page-break-before reads of one section's blocks.
 *
 * `breaksBeforeAt` is the authored break, except on an empty section mark after its section's
 * content. `keepsBeforeAtPageStart` says whether a paragraph keeps its space before when it
 * opens a page. A section's first block does, also when its own page break before opens the
 * page from a continuous section; a paragraph after a leading table is not one. Any other
 * paragraph with a page break before does only in legacy compatibility modes. Ordinary
 * pagination drops it. `opensSection` must turn false once any in-flow block is placed.
 *
 * `spaceBeforeAt` is the space before a paragraph asks for. The document's first paragraph
 * takes no automatic space before (`w:beforeAutospacing`), as an HTML page's first block
 * does, also below a header that pushes the body down. Neither does the paragraph right after
 * a floating table (`w:tblpPr`, CT_TblPPr, §17.4.57), beside, below, or above that table. An
 * authored measurement stays in both cases.
 */
export function pageBreakBeforeRules(
  section: SectionBlocks,
  compatibilityMode: number | undefined,
  opensSection: () => boolean,
  opensDocument = false
) {
  const sectionBlockCount = section.blocks.length;
  const breakKeepsBefore = hasCompatibilityRule(compatibilityMode, 'pageBreakBeforeKeepsSpace');
  const followsFloatingTable = (at: number): boolean => {
    const previous = section.blocks[at - 1];
    return previous?.kind === 'table' && section.floatingTables.has(previous.table.id);
  };
  const breaksBeforeAt = (at: number, entry: BreakingParagraph): boolean =>
    paragraphBreaksBefore(entry.props) &&
    !markIgnoresPageBreakBefore(entry.paragraph, at, sectionBlockCount);
  return {
    breaksBeforeAt,
    keepsBeforeAtPageStart: (at: number, entry: BreakingParagraph): boolean =>
      opensSection() || ((breakKeepsBefore || at === 0) && breaksBeforeAt(at, entry)),
    spaceBeforeAt: (at: number, entry: BreakingParagraph, before: number): number =>
      ((opensDocument && at === 0 && opensSection()) || followsFloatingTable(at)) &&
      paragraphAutoSpacingSides(entry.props).before
        ? 0
        : before,
  };
}
