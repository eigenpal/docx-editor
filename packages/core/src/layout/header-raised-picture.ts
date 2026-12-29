// A header table under a picture that a later header paragraph raises over it.
//
// A header (`w:hdr`, CT_HdrFtr, ECMA-376 Part 1 §17.10.4) can open with an in-flow table, and a
// paragraph after the table can anchor a picture that `wp:positionV` (CT_PosV, §20.4.2.11) puts
// over the table. With square wrapping (`wp:wrapSquare`, CT_WrapSquare, §20.4.2.17) and no room
// for the table beside the picture, the whole header flow moves down until the table clears the
// picture. The bottom distance (`distB`) and the effect extent (`wp:effectExtent`,
// CT_EffectExtent, §20.4.2.6) count. The picture keeps the place that it had before the move, so
// the move happens once, and the header height grows by it. The clauses do not state this order:
// it is an observed rule of the modes where header text wraps (`headerFooterAnchorsWrapText`).
//
// This lane is narrow on purpose. The table opens the header, only paragraphs stand between it
// and the anchor paragraph, the picture is the one floating object of the header, its paragraph
// or the page positions it, and its band covers the top edge of the table. Every other header
// keeps the flow it had. `raised-picture-tables.ts` moves body tables.

import type { OoxmlElement, OoxmlPart } from '../store/package/ooxml-tree.ts';
import type { ExclusionZone } from './drawing-exclusion.ts';
import type { AnchoredDrawingRecord } from './drawing-layout.ts';
import { storyHoldsPositionedContent } from './hf-page-context.ts';
import type { BlockFragmentRecord, LayoutBox } from './semantic-records.ts';
import { frameOf } from './story-text-frames.ts';
import type { StyleCascadeTable } from './style-cascade.ts';
import { translateBlocks } from './translate-blocks.ts';

type Flow = { readonly blocks: BlockFragmentRecord[]; readonly bottom: number };

const TOLERANCE_PT = 0.01;

/**
 * `deps` for a story whose text outside table cells does not wrap. The line cache does not key
 * on the wrap setting, so the producer keeps these lines apart from wrapped ones.
 */
export function withoutTextWrap<T extends { readonly producer: string }>(deps: T) {
  return { ...deps, headerFooterAnchorsWrapText: false, producer: `${deps.producer}|unwrapped` };
}

/** Whether the band covers part of the table, and neither side of it holds the table. */
function blocksTable(table: LayoutBox, { input, verticalBand: band }: ExclusionZone): boolean {
  const room = Math.max(band.x - input.contentLeft, input.contentRight - band.x - band.width);
  return (
    table.x < band.x + band.width - TOLERANCE_PT &&
    table.x + table.width > band.x + TOLERANCE_PT &&
    table.width > room + TOLERANCE_PT
  );
}

/** Whether a text frame or a floating table gives the story positions of its own. */
function holdsFrames(
  part: OoxmlPart,
  blocks: readonly OoxmlElement[],
  styles: StyleCascadeTable | undefined
): boolean {
  return (
    storyHoldsPositionedContent(part) ||
    blocks.some((block) => block.kind === 'paragraph' && frameOf(block, styles) !== undefined)
  );
}

/**
 * The header flow below the picture that covers its opening table, or null when nothing moves.
 *
 * `flow`, `drawings`, and `zones` come from the first pass of the story, which wraps no text
 * around the picture except in its own paragraph. `unwrapped` lays the story out again without
 * that wrap. It runs only when the picture reaches into its own paragraph: below the moved
 * table, that paragraph is clear of the picture.
 */
export function headerBelowRaisedPicture(
  story: {
    readonly part: OoxmlPart;
    readonly blocks: readonly OoxmlElement[];
    readonly styles?: StyleCascadeTable | undefined;
    /** The sheet top in story coordinates, when the header knows it. */
    readonly sheetTop?: number | undefined;
  },
  flow: Flow,
  drawings: readonly AnchoredDrawingRecord[],
  zones: readonly ExclusionZone[],
  unwrapped: () => Flow
): Flow | null {
  const zone = zones[0];
  const drawing = drawings[0];
  const table = flow.blocks[0];
  if (zones.length !== 1 || drawings.length !== 1 || !zone || !drawing) return null;
  if (story.part.root.localName !== 'hdr' || table?.kind !== 'table') return null;
  if (drawing.wrap !== 'square' || drawing.layoutFallback) return null;
  const { verticalFrame } = drawing;
  if (verticalFrame !== 'paragraph' && !(verticalFrame === 'page' && story.sheetTop !== undefined))
    return null;
  const { y: bandTop, height } = zone.verticalBand;
  const move = bandTop + height - table.box.y;
  if (bandTop > table.box.y + TOLERANCE_PT || move <= TOLERANCE_PT) return null;
  if (!blocksTable(table.box, zone)) return null;
  // An anchor in a table cell is not among the blocks of the flow.
  const at = flow.blocks.findIndex(
    (block) => block.kind === 'paragraph' && block.paragraphId === zone.anchorParagraphId
  );
  const anchor = flow.blocks[at];
  if (!anchor || flow.blocks.slice(1, at).some((block) => block.kind !== 'paragraph')) return null;
  if (holdsFrames(story.part, story.blocks, story.styles)) return null;
  const settled = bandTop + height > anchor.box.y + TOLERANCE_PT ? unwrapped() : flow;
  return { blocks: [...translateBlocks(settled.blocks, 0, move)], bottom: settled.bottom + move };
}
