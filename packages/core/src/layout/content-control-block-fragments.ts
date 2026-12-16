// The fragments of a block-level content control (`w:sdt` around paragraphs and tables,
// `CT_SdtBlock`, ECMA-376 Part 1, 17.5.2.29): one box per page, the union of its paragraphs'
// content bounds and its tables' boxes.
//
// An equation (`m:oMath`, 22.1.2.77) paints past its line extent: tall parts and italic ink
// reach above the line and past the text column, or past the edge of a table cell
// (`w:tc`, `CT_Tc`, 17.4.65). The frame is drawn around that painted extent (`paintBox`), and hit
// tests keep the content bounds (`box`).
import { equationHostPaintBox } from './equation-paint-box.ts';
import {
  unionLayoutBoxes,
  type BlockFragmentRecord,
  type LayoutBox,
  type ParagraphFragmentRecord,
  type TableFragmentRecord,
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
 * Add the painted extent of each equation of `fragment`, offset into the body's space. A
 * fragment that clips to its box (a cell of an exact-height row, a frame) shows nothing past
 * it, so its equations add nothing.
 */
function addEquationPaints(
  paints: LayoutBox[],
  fragment: ParagraphFragmentRecord,
  offsetX: number,
  offsetY: number
): void {
  if (fragment.clipToBox) return;
  for (const line of fragment.lines) {
    for (const span of line.spans) {
      if (!span.equation) continue;
      const paint = equationHostPaintBox(span.equation);
      const baselineY = span.box.y + line.baseline + offsetY;
      paints.push({
        x: span.box.x + offsetX + paint.x,
        y: baselineY - span.equation.geometry.baseline + paint.y,
        width: paint.width,
        height: paint.height,
      });
    }
  }
}

/** The union of `box` and `paints`, or nothing when no paint reaches past `box`. */
function paintField(
  box: LayoutBox,
  paints: readonly LayoutBox[]
): { readonly paintBox?: LayoutBox } {
  if (paints.length === 0) return {};
  const union = unionLayoutBoxes([box, ...paints]);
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
  const paints: LayoutBox[] = [];
  addEquationPaints(paints, fragment, offsetX, offsetY);
  return paintField(box, paints);
}

/**
 * The painted extent of a table whose cell equations paint past `box`, offset like `box`, or
 * nothing when every equation stays inside it. The walk covers nested tables and repeated
 * header rows, which paint on the page too, and visits each fragment once.
 */
export function tablePaintField(
  table: TableFragmentRecord,
  box: LayoutBox,
  offsetX: number,
  offsetY: number
): { readonly paintBox?: LayoutBox } {
  const paints: LayoutBox[] = [];
  const pending: BlockFragmentRecord[] = [table];
  while (pending.length > 0) {
    const fragment = pending.pop()!;
    if (fragment.kind === 'paragraph') {
      addEquationPaints(paints, fragment, offsetX, offsetY);
      continue;
    }
    for (const row of fragment.rows) {
      for (const cell of row.cells) pending.push(...cell.blocks);
    }
  }
  return paintField(box, paints);
}

/** One fragment per page: the union of the control's paragraph boxes there. */
export function fragmentsForBlockControl(
  blockIds: readonly string[],
  blocksById: ReadonlyMap<string, readonly PlacedBlockBox[]>,
  work?: BlockFragmentWork
): ContentControlGeometryFragment[] {
  // A w:sdt (CT_SdtBlock, §17.5.2.29) around a single paragraph often
  // occupies one box. Keep the union arithmetic for fractional coordinates.
  if (blockIds.length === 1) {
    const entries = blocksById.get(blockIds[0]!);
    if (!entries || entries.length <= 1) {
      work && (work.blockLookups += 1);
      const entry = entries?.[0];
      if (!entry) return [];
      work && (work.blockCandidates += 1);
      const box = unionLayoutBoxes([entry.box])!;
      const paintBox = entry.paintBox && unionLayoutBoxes([entry.paintBox]);
      return [{ pageIndex: entry.pageIndex, box, ...(paintBox ? { paintBox } : {}) }];
    }
  }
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
