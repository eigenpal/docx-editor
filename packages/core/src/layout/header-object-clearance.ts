// The room that a header's own floating object takes above its first line.
//
// A header (`w:hdr`, CT_HdrFtr, ECMA-376 Part 1 §17.10.4) can open with a paragraph that anchors
// a floating object (`wp:anchor`, CT_Anchor, §20.4.2.3) with square wrapping (`wp:wrapSquare`,
// CT_WrapSquare, §20.4.2.17). When the object leaves no room beside it, the first line starts
// below it (`story-own-anchors.ts`). The object is not in the flow, so the room above that line
// does not count against the height limit of the story (`furniture-story-limit.ts`).

import { SQUARE_WRAP_MIN_PASSAGE_PT, type ExclusionZone } from './drawing-exclusion.ts';
import type { BlockFragmentRecord, ParagraphFragmentRecord } from './semantic-records.ts';

const TOLERANCE_PT = 0.01;

/** The first paragraph of a story in its flow, or undefined when a table opens the flow. */
function leadingFlowParagraph(
  fragments: readonly BlockFragmentRecord[]
): ParagraphFragmentRecord | undefined {
  for (const fragment of fragments) {
    if (fragment.kind !== 'paragraph') return undefined;
    if (!fragment.outOfFlow) return fragment;
  }
  return undefined;
}

/** Whether the object leaves no usable passage on its left or on its right. */
function fillsTheWidth({ input, verticalBand: band }: ExclusionZone): boolean {
  return (
    band.x - input.contentLeft < SQUARE_WRAP_MIN_PASSAGE_PT &&
    input.contentRight - (band.x + band.width) < SQUARE_WRAP_MIN_PASSAGE_PT
  );
}

/**
 * How far the header's first line moved down to clear a square object of its own paragraph, in
 * points, or 0. `zones` are the wrap zones that the story settled under. The object must block
 * the place where the line starts without it.
 */
export function headerObjectClearance(
  part: { readonly root: { readonly localName: string } },
  fragments: readonly BlockFragmentRecord[],
  zones: readonly ExclusionZone[]
): number {
  if (part.root.localName !== 'hdr' || zones.length === 0) return 0;
  const first = leadingFlowParagraph(fragments);
  const line = first?.lines[0]?.box;
  if (!first || !line || line.y <= first.box.y + TOLERANCE_PT) return 0;
  let clearance = 0;
  for (const zone of zones) {
    if (zone.sourceKind || zone.anchorParagraphId !== first.paragraphId) continue;
    if (zone.input.mode !== 'square' || !fillsTheWidth(zone)) continue;
    const { y, height } = zone.verticalBand;
    if (y >= first.box.y + line.height || y + height > line.y + TOLERANCE_PT) continue;
    clearance = Math.max(clearance, y + height - first.box.y);
  }
  return clearance;
}
