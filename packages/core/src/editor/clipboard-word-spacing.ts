import {
  findNode,
  parentNodeOf,
  paragraphTextOf,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import type { SemanticPosition } from '@docx-editor.dev/core/layout';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import { holdsWholeWords, spacedLanding, spacedRemoval } from './surface-move-spacing.ts';
import { displayedReplacement } from './surface-format-positions.ts';

/** Smart cut and paste change ordinary spaces in literal runs (w:t, CT_Text,
 * ECMA-376 Part 1 §17.3.3.31). Fields, controls, and revision boundaries keep exact offsets.
 */
function literalParagraph(part: OoxmlPart, paragraphId: string): string | null {
  const parent = parentNodeOf(part, paragraphId);
  if (parent?.kind !== 'body' && parent?.kind !== 'tableCell') return null;
  const p = findNode(part, paragraphId);
  if (
    p?.kind !== 'paragraph' ||
    !p.children.every(
      (child) =>
        child.kind === 'paragraphProperties' ||
        (child.kind === 'run' &&
          child.children.every((item) => item.kind === 'runProperties' || item.kind === 'text'))
    )
  )
    return null;
  return paragraphTextOf(part, paragraphId);
}

export function wordCutRange(surface: PaginatedSurface, copied: string) {
  const { selection, cellSelection } = surface.state();
  const displayed = displayedReplacement(surface);
  const { anchor, head } = displayed?.caret ?? selection;
  if (
    cellSelection ||
    anchor.paragraphId !== head.paragraphId ||
    surface.editingMode() !== 'edit' ||
    surface.activeScope().kind !== 'body'
  )
    return null;
  const text = literalParagraph(displayed?.part ?? surface.session.part(), head.paragraphId);
  const start = Math.min(anchor.offset, head.offset);
  const end = Math.max(anchor.offset, head.offset);
  if (
    text === null ||
    (start === 0 && end === text.length) ||
    !holdsWholeWords(text, start, end) ||
    text.slice(start, end) !== copied
  )
    return null;
  return { paragraphId: head.paragraphId, start, end, ...spacedRemoval(text, start, end) };
}

export function wordPasteLanding(part: OoxmlPart, at: SemanticPosition) {
  const landing = spacedLanding(true, at, literalParagraph(part, at.paragraphId));
  return { ...landing.at, ops: landing.ops };
}
