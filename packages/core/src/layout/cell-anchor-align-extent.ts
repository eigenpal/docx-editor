// How far a cell's anchored drawings reach below their paragraphs, for vertical alignment.
//
// A centred or bottom-aligned cell (`w:vAlign`, ECMA-376 Part 1 §17.4.83, `CT_VerticalJc`)
// aligns its text together with the drawings it lays out (`wp:anchor` §20.4.2.3,
// `@layoutInCell`). A drawing placed by an offset from its paragraph or line
// (`wp:positionV` §20.4.2.11, `ST_RelFromV` §20.4.3.5) extends the aligned box down to
// its bottom edge. An offset above the paragraph does not extend the box upward. A drawing
// laid out against the page, or aligned rather than offset, does not count.

import type { OoxmlElement } from '../store/package/ooxml-tree.ts';
import {
  anchorLaidOutInCell,
  cellAnchorScope,
  type CellAnchorScope,
} from './cell-anchor-layout.ts';
import {
  anchoredDrawingAtomsInParagraph,
  drawingModelOffsetsInParagraph,
  emuToPointsSafe,
  type InlineDrawingLayoutContext,
} from './drawing-layout.ts';
import type { BlockFragmentRecord } from './semantic-records.ts';

/**
 * The lowest bottom edge of the drawings that `blocks` lay out in their cell, in the blocks'
 * coordinates, or `-Infinity` when no such drawing exists.
 */
export function cellAnchoredDrawingsBottom(
  blocks: readonly BlockFragmentRecord[],
  authoredBlocks: readonly OoxmlElement[],
  layout: InlineDrawingLayoutContext | undefined,
  scope: CellAnchorScope
): number {
  let bottom = Number.NEGATIVE_INFINITY;
  if (!layout) return bottom;
  for (const block of blocks) {
    if (block.kind !== 'paragraph') continue;
    const paragraph = authoredBlocks.find(
      (candidate) => candidate.kind === 'paragraph' && candidate.id === block.paragraphId
    );
    if (!paragraph) continue;
    const atoms = anchoredDrawingAtomsInParagraph(paragraph, layout);
    if (atoms.length === 0) continue;
    let offsets: ReadonlyMap<string, number> | undefined;
    for (const { atomId, projection } of atoms) {
      if (projection.hidden || projection.anchor?.simplePos) continue;
      const vertical = projection.position?.vertical;
      if (!vertical || vertical.align !== null || vertical.offsetEmu === null) continue;
      if (vertical.relativeFrom !== 'paragraph' && vertical.relativeFrom !== 'line') continue;
      if (!anchorLaidOutInCell(projection, scope)) continue;
      const offset = emuToPointsSafe(vertical.offsetEmu);
      const height = emuToPointsSafe(projection.extentEmu.cy);
      if (offset === null || height === null) continue;
      let top = block.box.y;
      if (vertical.relativeFrom === 'line') {
        offsets ??= drawingModelOffsetsInParagraph(paragraph);
        const start = offsets.get(atomId);
        const line =
          start === undefined
            ? undefined
            : block.lines.find((entry) => start >= entry.range.start && start < entry.range.end);
        if (!line) continue;
        top = line.box.y;
      }
      bottom = Math.max(bottom, top + offset + Math.max(0, height));
    }
  }
  return bottom;
}

/**
 * The height a centred or bottom-aligned cell aligns: its text from `contentTop` to
 * `contentBottom`, extended down to the drawings the cell lays out.
 */
export function cellAlignedContentHeight(
  entry: {
    readonly cell: { readonly blocks: readonly OoxmlElement[] };
    readonly blocks: readonly BlockFragmentRecord[];
    readonly contentTop: number;
    readonly contentBottom: number;
  },
  deps: Parameters<typeof cellAnchorScope>[1] & {
    readonly inlineDrawingLayout?: InlineDrawingLayoutContext;
  }
): number {
  const scope = cellAnchorScope(true, deps);
  const drawn = cellAnchoredDrawingsBottom(
    entry.blocks,
    entry.cell.blocks,
    deps.inlineDrawingLayout,
    scope
  );
  return Math.max(entry.contentBottom, drawn) - entry.contentTop;
}
