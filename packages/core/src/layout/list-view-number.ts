// The number an All Markup list item shows when tracked changes move it.
//
// `list-number-changes.ts` decides the numbers. This module holds what each item shows, so
// that the places that copy an item (a table cell's marker, the relabel after a reused
// layout) keep it, and it places the two numbers of a changed marker.

import { rtlListMarkerPieces } from './list-marker-bidi.ts';
import { markerComplexStyle, rememberMarkerComplexStyle } from './list-marker-complex-face.ts';
import { listMarkerWidth } from './list-marker-geometry.ts';
import { ltrListMarkerPieces } from './list-marker-script.ts';
import type { OoxmlElement } from '@docx-editor.dev/core/store';
import type { ResolvedListItem } from './list-resolve.ts';
import { paragraphMarkRevisionsOf } from './revision-projection.ts';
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

/** Per derived item: its change, or null for an item that only shows another number. */
const viewNumbers = new WeakMap<ResolvedListItem, ListMarkerChangeRecord | null>();

const insertedMarks = new WeakSet<ResolvedListItem>();

/** Notes that `paragraph`, numbered by `item`, has a tracked inserted or moved-to mark. */
export function rememberInsertedMark(item: ResolvedListItem, paragraph: OoxmlElement): void {
  const revisions = paragraphMarkRevisionsOf(paragraph);
  if (revisions.some((revision) => revision.kind === 'insert' || revision.kind === 'moveTo'))
    insertedMarks.add(item);
}

/** Whether the paragraph of `item` has a tracked inserted or moved-to mark. */
export function holdsInsertedMark(item: ResolvedListItem): boolean {
  return insertedMarks.has(item);
}

/** Record that `item` shows the numbers of the revision views: `change`, or null for one. */
export function rememberViewNumber(
  item: ResolvedListItem,
  change: ListMarkerChangeRecord | null
): void {
  viewNumbers.set(item, change);
}

/** Give `to`, a copy of `from` with another face, the numbers `from` shows. */
export function carryViewNumber(from: ResolvedListItem, to: ResolvedListItem): void {
  const change = viewNumbers.get(from);
  if (change !== undefined) viewNumbers.set(to, change);
}

/** Whether `item` shows the numbers of the revision views rather than its own counter. */
export function showsViewNumber(item: ResolvedListItem): boolean {
  return viewNumbers.has(item);
}

/** The two numbers `item` shows, or undefined for a marker that shows one. */
export function listNumberChangeOf(item: ResolvedListItem): ListMarkerChangeRecord | undefined {
  return viewNumbers.get(item) ?? undefined;
}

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
  rtl: boolean
): readonly ListMarkerPieceRecord[] {
  const complex = markerComplexStyle(item);
  // From the leading edge: the left for left to right, the right for right to left.
  let edge = rtl ? box.x + box.width : box.x;
  const bySide = CHANGE_SIDES.filter((side) => change[side] !== undefined).map((side) => {
    const text = change[side]!;
    const sideItem = { ...item, markerText: text };
    rememberMarkerComplexStyle(sideItem, complex);
    const width = listMarkerWidth(sideItem, measurer);
    const sideBox = { ...box, x: rtl ? edge - width : edge, width };
    edge = rtl ? edge - width : edge + width;
    const parts = (rtl
      ? rtlListMarkerPieces(text, item.markerStyle, sideBox, measurer, complex)
      : ltrListMarkerPieces(text, item.markerStyle, sideBox, measurer)) ?? [
      { text, style: item.markerStyle, box: sideBox },
    ];
    return parts.map((part) => ({ ...part, change: side }));
  });
  // Visual order runs left to right, so a right-to-left marker lists its last side first.
  return (rtl ? bySide.reverse() : bySide).flat();
}
