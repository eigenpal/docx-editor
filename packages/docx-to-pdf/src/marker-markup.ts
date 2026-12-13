/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import {
  mapSymbolPuaText,
  type LayoutBox,
  type SemanticSpanVisit,
} from '@docx-editor.dev/core/layout';

/**
 * A w:lvlText glyph (CT_LevelText, ECMA-376 Part 1, 17.9.11) can keep its
 * private code in the embedded font. Copy the Unicode character from the
 * font mapping, followed by a space only for a painted w:suff gap
 * (CT_LevelSuffix, 17.9.28).
 */
export function markerLogicalText(text: string, family: string | null, gap: boolean): string {
  const label = mapSymbolPuaText(text, family);
  return gap ? label + ' ' : label;
}

/**
 * The revisions a list number shows. The number belongs to the paragraph mark, so it shows the
 * mark's insertion or deletion; a formatting change to the mark leaves it unmarked.
 */
export function markerRevisions(visit: SemanticSpanVisit) {
  const revisions = visit.paragraph.markRevisions?.filter(({ kind }) => kind !== 'format');
  return revisions?.length ? revisions : undefined;
}

/**
 * Where a list number paints, in absolute points. When the number shows a revision, its marks
 * run on across the gap after it, up to the paragraph's text, since that gap belongs to the
 * number. Only a number in one piece runs on: a right-to-left number comes in visual pieces.
 */
export function markerMarkBox(
  visit: SemanticSpanVisit,
  box: LayoutBox,
  single: boolean
): LayoutBox {
  const x = box.x + visit.storyOrigin.x;
  const placed = { ...box, x, y: box.y + visit.storyOrigin.y };
  if (!single || !markerRevisions(visit)) return placed;
  const gap = visit.absoluteBox.x - (x + box.width);
  return gap > 0 ? { ...placed, width: box.width + gap } : placed;
}
