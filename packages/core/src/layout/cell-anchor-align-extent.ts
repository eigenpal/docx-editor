// The box a centred or bottom-aligned table cell aligns: its text and its anchored objects.
//
// A centred or bottom-aligned cell (`w:vAlign`, ECMA-376 Part 1 §17.4.83, `CT_VerticalJc`)
// aligns its text together with the objects it lays out (`wp:anchor` §20.4.2.3,
// `@layoutInCell`). An object placed by an offset from its paragraph or line
// (`wp:positionV` §20.4.2.11, `ST_RelFromV` §20.4.3.5) extends the aligned box down to its
// bottom edge, whether or not it wraps text. An object above the text does not extend the box
// upward, and one laid out against the page, or aligned rather than offset, does not count.
// A square-wrapped picture (wp:wrapSquare, CT_WrapSquare, §20.4.2.17) with an offset
// from the cell margin also extends the box. Measure from the cell content top so
// w:vAlign (CT_VerticalJc, §17.4.83) does not center the text below the picture.

import type { OoxmlElement } from '../store/package/ooxml-tree.ts';
import { cellAnchorsAlignedBottom } from './cell-paragraph-anchors.ts';
import type { BlockFragmentRecord } from './semantic-records.ts';
import type { TableFlowDeps } from './semantic-table-layout.ts';

/**
 * The bottom of a cell's aligned content: `contentBottom`, extended down to the objects the
 * cell lays out. A `btLr` cell lays its text along the row, so its objects do not extend it.
 */
export function cellAlignedContentBottom(
  contentTop: number,
  contentBottom: number,
  cell: { readonly blocks: readonly OoxmlElement[]; readonly textDirection: string },
  blocks: readonly BlockFragmentRecord[],
  deps: TableFlowDeps
): number {
  if (cell.textDirection !== 'horizontal') return contentBottom;
  return Math.max(contentBottom, cellAnchorsAlignedBottom(contentTop, cell.blocks, blocks, deps));
}

/** The height a centred or bottom-aligned cell aligns, from `contentTop`. */
export function cellAlignedContentHeight(
  entry: {
    readonly cell: { readonly blocks: readonly OoxmlElement[]; readonly textDirection: string };
    readonly blocks: readonly BlockFragmentRecord[];
    readonly contentTop: number;
    readonly contentBottom: number;
  },
  deps: TableFlowDeps
): number {
  return (
    cellAlignedContentBottom(
      entry.contentTop,
      entry.contentBottom,
      entry.cell,
      entry.blocks,
      deps
    ) - entry.contentTop
  );
}
