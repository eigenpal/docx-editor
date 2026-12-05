// The fragments of a block-level content control (`w:sdt` around paragraphs, `CT_SdtBlock`,
// ECMA-376 Part 1, 17.5.2.29): one box per page, the union of its paragraphs' content bounds.
//
// An equation (`m:oMath`, 22.1.2.77) paints past its line extent: tall parts and italic ink
// reach above the line and past the text column. The frame is drawn around that painted
// extent (`paintBox`), and hit tests keep the content bounds (`box`).
import { equationHostPaintBox } from './equation-paint-box.ts';
import {
  unionLayoutBoxes,
  type LayoutBox,
  type ParagraphFragmentRecord,
} from './semantic-records.ts';
import type { ContentControlGeometryFragment } from './semantic-control-records.ts';

/** One paragraph of a block control on one page, in the body's content-box space. */
export interface PlacedBlockBox {
  readonly pageIndex: number;
  readonly blockId: string;
  readonly box: LayoutBox;
  /** The painted extent, when an equation in the paragraph paints past `box`. */
  readonly paintBox?: LayoutBox;
}

/** The block work counters that {@link fragmentsForBlockControl} adds to. */
export interface BlockFragmentWork {
  blockLookups: number;
  blockCandidates: number;
}

/**
 * The painted extent of a paragraph whose equations paint past `box`, offset like `box`, or
 * nothing when every equation stays inside it.
 */
export function paragraphPaintField(
  fragment: ParagraphFragmentRecord,
  box: LayoutBox,
  offsetX: number,
  offsetY: number
): { readonly paintBox?: LayoutBox } {
  let paints: LayoutBox[] | null = null;
  for (const line of fragment.lines) {
    for (const span of line.spans) {
      if (!span.equation) continue;
      const paint = equationHostPaintBox(span.equation);
      const baselineY = span.box.y + line.baseline + offsetY;
      (paints ??= [box]).push({
        x: span.box.x + offsetX + paint.x,
        y: baselineY - span.equation.geometry.baseline + paint.y,
        width: paint.width,
        height: paint.height,
      });
    }
  }
  const union = paints ? unionLayoutBoxes(paints) : null;
  if (
    !union ||
    (union.x === box.x &&
      union.y === box.y &&
      union.width === box.width &&
      union.height === box.height)
  ) {
    return {};
  }
  return { paintBox: union };
}

/** One fragment per page: the union of the control's paragraph boxes there. */
export function fragmentsForBlockControl(
  blockIds: readonly string[],
  blocksById: ReadonlyMap<string, readonly PlacedBlockBox[]>,
  work?: BlockFragmentWork
): ContentControlGeometryFragment[] {
  const byPage = new Map<number, { boxes: LayoutBox[]; paints: LayoutBox[]; painted: boolean }>();
  const seen = new Set<string>();
  for (const blockId of blockIds) {
    if (seen.has(blockId)) continue;
    seen.add(blockId);
    work && (work.blockLookups += 1);
    for (const entry of blocksById.get(blockId) ?? []) {
      work && (work.blockCandidates += 1);
      let group = byPage.get(entry.pageIndex);
      if (!group) byPage.set(entry.pageIndex, (group = { boxes: [], paints: [], painted: false }));
      group.boxes.push(entry.box);
      group.paints.push(entry.paintBox ?? entry.box);
      group.painted ||= entry.paintBox !== undefined;
    }
  }
  return [...byPage.entries()]
    .sort(([a], [b]) => a - b)
    .flatMap(([pageIndex, group]) => {
      const box = unionLayoutBoxes(group.boxes);
      const paintBox = group.painted ? unionLayoutBoxes(group.paints) : null;
      return box ? [{ pageIndex, box, ...(paintBox ? { paintBox } : {}) }] : [];
    });
}
