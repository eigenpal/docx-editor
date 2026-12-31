// A floating drawing can take the paragraph under its new top as its anchor.
// The anchor decides which text wraps: a drawing dragged above its anchor paragraph still
// left the text between the drop point and the anchor running under it. The move is one
// transaction (delete, then insert at the target paragraph's start with the new position),
// so it is one undo step and syncs as ordinary drawing ops.

import type { DrawingPositionInput } from '../store/package/drawing-projection.ts';
import type { OoxmlDrawingNode, OoxmlNode } from '../store/package/ooxml-tree.ts';
import { findNode, parentNodeOf } from '../store/package/ooxml-edit.ts';
import { drawingAnchorLocked, drawingWithPosition } from '../store/store/tree-op-drawings.ts';
import type { DrawingTreeDocOp } from '../store/store/tree-op-types.ts';
import { wrapsText } from '../layout/anchor-content-top.ts';
import type { AnchoredDrawingRecord } from '../layout/drawing-layout.ts';
import type { ParagraphFragmentRecord } from '../layout/semantic-records.ts';
import { nearestColumn, pageColumnsOf, type PageColumn } from './page-columns.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';

const EMU_PER_POINT = 12_700;

/** The vertical frames whose origin does not depend on the anchor paragraph. */
const PAGE_FRAMES: ReadonlySet<string> = new Set([
  'page',
  'margin',
  'topMargin',
  'bottomMargin',
  'insideMargin',
  'outsideMargin',
]);

/** What a re-anchor needs: the drawing's ops and the paragraph that will hold it. */
export interface DrawingReanchorPlan {
  readonly ops: readonly DrawingTreeDocOp[];
  readonly paragraphId: string;
  readonly previousDrawingIds: ReadonlySet<string>;
}

function drawingIdsIn(node: OoxmlNode, into: Set<string>): Set<string> {
  if (node.kind === 'drawing') into.add(node.id);
  if ('children' in node) for (const child of node.children) drawingIdsIn(child, into);
  return into;
}

/** Whether the drawing sits directly in a run, with no fallback wrapper or text box story. */
function plainRunDrawing(surface: PaginatedSurface, drawing: OoxmlNode): boolean {
  const part = surface.session.part();
  const parent = parentNodeOf(part, drawing.id);
  if (!parent || parent.kind !== 'run') return false;
  let textbox = false;
  const walk = (node: OoxmlNode): void => {
    if (textbox) return;
    if (node.kind !== 'textValue' && node.localName === 'txbxContent') textbox = true;
    else if ('children' in node) node.children.forEach(walk);
  };
  walk(drawing);
  return !textbox;
}

function recordOf(surface: PaginatedSurface, drawingNodeId: string) {
  const pages = surface.layout().pages;
  for (const page of pages) {
    const record = page.anchoredDrawings?.find((d) => d.drawingNodeId === drawingNodeId);
    if (record) return { page, record };
  }
  return null;
}

/** The new top of the drawing's frame, in page points, or null when it cannot be known. */
function newTopOf(record: AnchoredDrawingRecord, position: DrawingPositionInput): number | null {
  if (position.mode !== 'frame' || position.verticalEmu === undefined) return null;
  if (position.relativeToV !== undefined && position.relativeToV !== record.verticalFrame)
    return null;
  return record.verticalFrameOrigin + position.verticalEmu / EMU_PER_POINT;
}

/** The new middle of the drawing's frame across the page, or null when it cannot be known. */
function newMiddleOf(record: AnchoredDrawingRecord, position: DrawingPositionInput): number | null {
  const half = record.width / 2;
  if (position.horizontalEmu === undefined) return record.x + half;
  if (position.relativeToH !== undefined && position.relativeToH !== record.horizontalFrame)
    return null;
  return record.horizontalFrameOrigin + position.horizontalEmu / EMU_PER_POINT + half;
}

/**
 * `position` measured from the paragraph's column in place of the anchor's, so the drawing
 * stays at the place the move gave it. wp:positionH (CT_PosH, ECMA-376 Part 1, 20.4.2.10)
 * measures from its base (ST_RelFromH, Part 1, 20.4.3.4). Only the base `column` follows the
 * column of the anchor: the others belong to the page, also when its sections have different
 * margins. Null when the new offset cannot be known.
 */
function positionInColumn(
  record: AnchoredDrawingRecord,
  position: DrawingPositionInput,
  columns: ReturnType<typeof pageColumnsOf>,
  from: PageColumn,
  to: PageColumn
): DrawingPositionInput | null {
  const base = position.relativeToH ?? record.horizontalFrame;
  // Without an offset, the drawing can be aligned in its base, and the size of the base counts.
  const offset = position.horizontalEmu;
  if (base === 'column') {
    if (offset === undefined) return sameEdges(from, to) ? position : null;
    const shift = to.left - from.left;
    return { ...position, horizontalEmu: Math.round(offset - shift * EMU_PER_POINT) };
  }
  // Layout measures the right edge of these bases from the first column of the section, and
  // the alignments `inside` and `outside` (ST_AlignH, Part 1, 20.4.3.1) from its margins.
  const sideBand = base === 'insideMargin' || base === 'outsideMargin';
  const aligned = offset === undefined && (sideBand || base === 'page' || base === 'margin');
  if (from.section === to.section || !(sideBand || aligned)) return position;
  const [before, after] = [from, to].map(({ section }) => columns.ofSection.get(section)!);
  // An offset in the only column of a section measures from the edge of the page.
  if (!aligned && before!.length === 1 && after!.length === 1) return position;
  return sameEdges(before![0]!, after![0]!) && sameEdges(before!.at(-1)!, after!.at(-1)!)
    ? position
    : null;
}

/** Whether two columns have the same left and right edges. */
function sameEdges(one: PageColumn, other: PageColumn): boolean {
  return Math.abs(one.left - other.left) < 0.001 && Math.abs(one.width - other.width) < 0.001;
}

/**
 * The column the anchor sits in. The anchor paragraph can continue in the next column; the
 * `column` base then tells which of its parts holds the anchor.
 */
function anchorColumn(
  columns: ReturnType<typeof pageColumnsOf>,
  sourceIndex: number,
  record: AnchoredDrawingRecord
): PageColumn {
  const own = columns.ofParagraph[sourceIndex]!;
  if (record.horizontalFrame !== 'column') return own;
  const distance = ({ left }: PageColumn) => Math.abs(left - record.horizontalFrameOrigin);
  return columns.ofSection
    .get(own.section)!
    .reduce((best, column) => (distance(column) < distance(best) ? column : best));
}

/** The top and bottom of the text `fragments` cover. */
function verticalExtent(fragments: readonly ParagraphFragmentRecord[]) {
  return {
    top: Math.min(...fragments.map(({ box }) => box.y)),
    bottom: Math.max(...fragments.map(({ box }) => box.y + box.height)),
  };
}

/**
 * The paragraph at height `top` in the column where the drawing lands, and that column.
 *
 * Paragraphs of different columns share a height (w:cols, CT_Columns, ECMA-376 Part 1,
 * 17.6.4), so the column comes first. The drawing leaves the column of its anchor only when
 * its middle crosses into another one, or when it lands in another section.
 */
function landingParagraph(
  paragraphs: readonly ParagraphFragmentRecord[],
  columns: ReturnType<typeof pageColumnsOf>,
  from: PageColumn,
  record: AnchoredDrawingRecord,
  middle: number | null,
  top: number
): { readonly target: ParagraphFragmentRecord; readonly column: PageColumn } | null {
  const extents = [...columns.ofSection.keys()].map((section) => ({
    section,
    ...verticalExtent(paragraphs.filter((_, i) => columns.ofParagraph[i]!.section === section)),
  }));
  const page = verticalExtent(paragraphs);
  const { section } =
    extents.find((extent) => extent.top <= top && top < extent.bottom) ??
    (top < page.top ? extents.find((extent) => extent.top === page.top) : undefined) ??
    (top >= page.bottom ? extents.find((extent) => extent.bottom === page.bottom) : undefined) ??
    {};
  if (!section) return null;
  const choices = columns.ofSection.get(section)!;
  const shown = record.x + record.width / 2;
  const landed = nearestColumn(choices, middle ?? shown);
  const column =
    section === from.section && landed === nearestColumn(choices, shown) ? from : landed;
  const inColumn = paragraphs.filter((_, i) => columns.ofParagraph[i] === column);
  if (inColumn.length === 0) return null;
  const first = inColumn[0]!;
  const last = inColumn[inColumn.length - 1]!;
  const target =
    inColumn.find(({ box }) => box.y <= top && top < box.y + box.height) ??
    (top < first.box.y ? first : top >= last.box.y + last.box.height ? last : undefined);
  return target ? { target, column } : null;
}

/**
 * The ops that move a floating body drawing to the paragraph under its new top, with
 * `position` adjusted to the new paragraph. Null keeps the anchor: an unchanged position, a
 * locked anchor, a line-relative or character-relative frame, a drawing in a table or another story, a target
 * that starts on another page, the same paragraph, or a later paragraph whose position
 * can change when the drawing stops wrapping the text above it.
 */
export function planDrawingReanchor(
  surface: PaginatedSurface,
  drawingNodeId: string,
  position: DrawingPositionInput
): DrawingReanchorPlan | null {
  if (surface.storyScope().kind !== 'body' || surface.editingMode() !== 'edit') return null;
  const found = recordOf(surface, drawingNodeId);
  if (!found) return null;
  const { page, record } = found;
  if (record.horizontalFrame === 'character' || record.verticalFrame === 'line') return null;
  const paragraphs = page.fragments.filter(
    (f): f is ParagraphFragmentRecord =>
      f.kind === 'paragraph' && !f.positionedFrame && !f.outOfFlow
  );
  // A top-level body anchor only: an anchor in a table cell lays out in the cell.
  const sourceIndex = paragraphs.findIndex((f) => f.paragraphId === record.anchorParagraphId);
  if (sourceIndex < 0) return null;
  const top = newTopOf(record, position);
  if (top === null || !Number.isFinite(top)) return null;
  // wp:wrapTopAndBottom (CT_WrapTopBottom, ECMA-376 Part 1, 20.4.2.20) can push the
  // text below the drawing. Keep wp:anchor (CT_Anchor, Part 1, 20.4.2.3) in the same
  // paragraph when the top stays between text boxes. wp:positionV (CT_PosV, Part 1, 20.4.2.11)
  // measures wp:posOffset (ST_PositionOffset, Part 1, 20.4.2.12) from its positioning base.
  const columns = pageColumnsOf(surface, page, paragraphs);
  const from = anchorColumn(columns, sourceIndex, record);
  const middle = newMiddleOf(record, position);
  const landing = landingParagraph(paragraphs, columns, from, record, middle, top);
  if (!landing) return null;
  const { target } = landing;
  if (target.paragraphId === record.anchorParagraphId || target.fragmentIndex !== 0) return null;
  // The paragraph base is the paragraph containing the anchor (ST_RelFromV, Part 1, 20.4.3.5).
  // Removing a wrapping drawing can pull later paragraphs up. Their current boxes then
  // give the wrong offset. Keep the existing base: text after it already wraps around the
  // drawing. This applies to wp:wrapSquare (CT_WrapSquare, Part 1, 20.4.2.17),
  // wp:wrapThrough (CT_WrapThrough, Part 1, 20.4.2.18), wp:wrapTight (CT_WrapTight,
  // Part 1, 20.4.2.19), and wp:wrapTopAndBottom (CT_WrapTopBottom, Part 1, 20.4.2.20).
  if (
    record.verticalFrame === 'paragraph' &&
    wrapsText(record.wrap) &&
    paragraphs.indexOf(target) > sourceIndex
  )
    return null;
  const part = surface.session.part();
  const drawing = findNode(part, drawingNodeId);
  if (!drawing || drawing.kind !== 'drawing' || !plainRunDrawing(surface, drawing)) return null;
  if (drawingAnchorLocked(drawing as OoxmlDrawingNode)) return null;
  let scratch = 0;
  const scratchId = () => `reanchor-${++scratch}`;
  // The position it already has: the anchor stays too, wherever the frame's top is.
  if (drawingWithPosition(drawing as OoxmlDrawingNode, position, scratchId) === drawing)
    return null;
  // Drawings positioned from the same paragraph share its origin. One of them can push
  // the paragraph's text below it, so the text box alone does not give that origin.
  const targetOrigin =
    page.anchoredDrawings?.find(
      (other) =>
        other.anchorParagraphId === target.paragraphId && other.verticalFrame === 'paragraph'
    )?.verticalFrameOrigin ?? target.box.y;
  const verticalEmu =
    record.verticalFrame === 'paragraph'
      ? Math.round((top - targetOrigin) * EMU_PER_POINT)
      : PAGE_FRAMES.has(record.verticalFrame)
        ? position.verticalEmu
        : undefined;
  if (verticalEmu === undefined) return null;
  const placed = positionInColumn(record, position, columns, from, landing.column);
  if (!placed) return null;
  const moved = drawingWithPosition(
    drawing as OoxmlDrawingNode,
    { ...placed, verticalEmu },
    scratchId
  );
  if (!moved) return null;
  const targetNode = findNode(part, target.paragraphId);
  if (!targetNode) return null;
  return {
    ops: [
      { op: 'deleteDrawing', drawingNodeId },
      { op: 'insertDrawing', paragraphId: target.paragraphId, offset: 0, drawing: moved },
    ],
    paragraphId: target.paragraphId,
    previousDrawingIds: drawingIdsIn(targetNode, new Set()),
  };
}

/** The drawing the re-anchor inserted into `plan.paragraphId`, after the ops applied. */
function reanchoredDrawingId(surface: PaginatedSurface, plan: DrawingReanchorPlan): string | null {
  const paragraph = findNode(surface.session.part(), plan.paragraphId);
  if (!paragraph) return null;
  for (const id of drawingIdsIn(paragraph, new Set())) {
    if (!plan.previousDrawingIds.has(id)) return id;
  }
  return null;
}

/**
 * Moves a floating drawing to the paragraph under its new top and keeps it selected. False
 * when the anchor stays, or when the store refused the move: the plain position then applies.
 */
export function reanchorMovedDrawing(
  surface: PaginatedSurface,
  drawingNodeId: string,
  position: DrawingPositionInput
): boolean {
  const plan = planDrawingReanchor(surface, drawingNodeId, position);
  if (!plan || surface.applyDrawingOps(plan.ops).rejected) return false;
  const moved = reanchoredDrawingId(surface, plan);
  if (moved) surface.selectDrawing(moved, plan.paragraphId);
  return true;
}
