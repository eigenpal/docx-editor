// The number an All Markup list item shows when tracked changes move it.
//
// `list-number-changes.ts` decides the numbers, and `list-view-number-state.ts` keeps what
// each item shows, so that the places that copy an item (a table cell's marker, the relabel
// after a reused layout) keep it. This module places the two numbers of a changed marker.

import { rtlListMarkerPieces } from './list-marker-bidi.ts';
import { markerComplexStyle, rememberMarkerComplexStyle } from './list-marker-complex-face.ts';
import { listMarkerWidth } from './list-marker-geometry.ts';
import { ltrListMarkerPieces } from './list-marker-script.ts';
import type { ResolvedListItem } from './list-resolve.ts';
import type { ResolvedRunStyle } from './run-style.ts';
import type { LayoutBox, ListMarkerRecord, TextMeasurer } from './semantic-records.ts';

/**
 * The two numbers of a list marker that tracked changes move, in All Markup.
 *
 * The marker shows the number of the Original view struck, then the number of the Proposed
 * view underlined. A side is absent when the paragraph has no number in that view: a deleted list
 * paragraph shows only `removed`, an inserted one only `added`.
 * @public
 */
export interface ListMarkerChangeRecord {
  /** The number in the Original view. */
  readonly removed?: string;
  /** The number in the Proposed view. */
  readonly added?: string;
}

/**
 * One piece of a list marker in visual order, with its own face and box.
 * @public
 */
export interface ListMarkerPieceRecord extends Pick<ListMarkerRecord, 'text' | 'style' | 'box'> {
  /** The side of {@link ListMarkerRecord.change} this piece draws, for a changed marker. */
  readonly change?: keyof ListMarkerChangeRecord;
}

import { changeSideStyle } from './list-view-number-state.ts';

export { listNumberChangeOf } from './list-view-number-state.ts';

/** Whether two changes show the same numbers. */
export function sameListNumberChange(
  a: ListMarkerChangeRecord | undefined,
  b: ListMarkerChangeRecord | undefined
): boolean {
  return a === b || (a?.removed === b?.removed && a?.added === b?.added);
}

const CHANGE_SIDES = ['removed', 'added'] as const;

/**
 * The pieces of a changed marker in visual order, inside `box`. Each side measures and splits
 * as a marker of its own, so a right-to-left number keeps its period on its own side. In a
 * right-to-left paragraph the first side in logical order, `removed`, is on the right.
 */
export function changedMarkerPieces(
  change: ListMarkerChangeRecord,
  item: ResolvedListItem,
  box: LayoutBox,
  measurer: TextMeasurer,
  rtl: boolean,
  baseStyle: ResolvedRunStyle = item.markerStyle,
  baseComplex: ResolvedRunStyle | undefined = markerComplexStyle(item)
): readonly ListMarkerPieceRecord[] {
  // From the leading edge: the left for left to right, the right for right to left.
  let edge = rtl ? box.x + box.width : box.x;
  const bySide = CHANGE_SIDES.filter((side) => change[side] !== undefined).map((side) => {
    const text = change[side]!;
    const style = changeSideStyle(item, side, baseStyle);
    const complex = baseComplex && changeSideStyle(item, side, baseComplex);
    const sideItem = { ...item, markerText: text, markerStyle: style };
    rememberMarkerComplexStyle(sideItem, complex);
    const width = listMarkerWidth(sideItem, measurer);
    const sideBox = { ...box, x: rtl ? edge - width : edge, width };
    edge = rtl ? edge - width : edge + width;
    const parts = (rtl
      ? rtlListMarkerPieces(text, style, sideBox, measurer, complex)
      : ltrListMarkerPieces(text, style, sideBox, measurer)) ?? [{ text, style, box: sideBox }];
    return parts.map((part) => ({ ...part, change: side }));
  });
  // Visual order runs left to right, so a right-to-left marker lists its last side first.
  return (rtl ? bySide.reverse() : bySide).flat();
}
