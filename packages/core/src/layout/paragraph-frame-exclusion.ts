// Text frames share bounded scanline reflow with drawings and floating tables.
import type { OoxmlElement } from '@docx-editor.dev/core/store';
import { weakRefOf, type WeakRefOf } from '../store/package/weak-ref.ts';
import type { ExclusionColumnLayout, ExclusionZone } from './drawing-exclusion.ts';
import type { ParagraphFrameWrap } from './paragraph-frame.ts';
import type { LayoutBox, PageRecord, ParagraphFragmentRecord } from './semantic-records.ts';
import type { StyleCascadeTable } from './style-cascade.ts';

const styleFrames = new WeakMap<StyleCascadeTable, boolean>();

/** Whether the document defaults or any style give a paragraph `w:framePr`, cached per table. */
export function hasStyleFrames(styles: StyleCascadeTable): boolean {
  let hasStyleFrame = styleFrames.get(styles);
  if (hasStyleFrame === undefined) {
    hasStyleFrame = styles.docDefaultsParagraph.some(
      (property) => property.localName === 'framePr'
    );
    for (const style of styles.styles.values()) {
      if (style.paragraphProperties.some((property) => property.localName === 'framePr')) {
        hasStyleFrame = true;
        break;
      }
    }
    styleFrames.set(styles, hasStyleFrame);
  }
  return hasStyleFrame;
}

/**
 * Cheap admission check; unsupported frames produce no zones during collection.
 *
 * A paragraph is part of a text frame when its `w:pPr` holds `w:framePr` (CT_FramePr, ECMA-376
 * Part 1 §17.3.1.11). Each layout pass builds a new block list: an edit replaces one block, and a
 * large open lays out a growing prefix. The blocks are immutable, so a list that shares its head
 * and tail with a recently checked list reads only the blocks between them.
 */
export function hasParagraphFrames(
  blocks: readonly OoxmlElement[],
  styles: StyleCascadeTable | undefined
): boolean {
  if (styles && hasStyleFrames(styles)) return true;
  let framed = framedBlockLists.get(blocks);
  if (framed === undefined) {
    const framedAt = firstFramedBlock(blocks);
    framed = framedAt >= 0;
    framedBlockLists.set(blocks, framed);
    rememberCheckedList(blocks, framedAt);
  }
  return framed;
}

/** Whether a block list holds a framed paragraph, by list; the blocks never change. */
const framedBlockLists = new WeakMap<readonly OoxmlElement[], boolean>();

/**
 * A checked block list, and the index of its first framed paragraph, or -1. The list is held
 * weakly: the ring never keeps a closed document's blocks.
 */
interface CheckedBlockList {
  readonly blocks: WeakRefOf<readonly OoxmlElement[]>;
  readonly framedAt: number;
}

/**
 * The block lists checked last, newest first. A few cover the body and the header and footer
 * stories of the sections that one pass lays out.
 */
const RECENT_CHECKED_LISTS = 4;
const recentCheckedLists: CheckedBlockList[] = [];

function rememberCheckedList(blocks: readonly OoxmlElement[], framedAt: number): void {
  recentCheckedLists.unshift({ blocks: weakRefOf(blocks), framedAt });
  if (recentCheckedLists.length > RECENT_CHECKED_LISTS) recentCheckedLists.pop();
}

/** Run `read` with no recent block lists, so each check reads its whole list. @internal */
export function withoutRecentBlockListsForTest<T>(read: () => T): T {
  const saved = recentCheckedLists.splice(0);
  try {
    return read();
  } finally {
    recentCheckedLists.splice(0, recentCheckedLists.length, ...saved);
  }
}

/**
 * The index of the first framed paragraph in `blocks`, or -1. Blocks that a recent list shares at
 * the same distance from the head or the tail keep the answer that list had, so only the blocks
 * between the shared head and tail are read. When the recent list had a frame outside its shared
 * head, it gives no answer.
 */
function firstFramedBlock(blocks: readonly OoxmlElement[]): number {
  let start = 0;
  let end = blocks.length;
  for (const recent of recentCheckedLists) {
    const previous = recent.blocks.deref();
    if (!previous) continue;
    const limit = Math.min(previous.length, blocks.length);
    let head = 0;
    while (head < limit && previous[head] === blocks[head]) head += 1;
    // The shared head holds the first frame of both lists.
    if (recent.framedAt >= 0 && recent.framedAt < head) return recent.framedAt;
    if (recent.framedAt >= 0) continue;
    let tail = 0;
    while (
      tail < limit - head &&
      previous[previous.length - 1 - tail] === blocks[blocks.length - 1 - tail]
    )
      tail += 1;
    // The shared head and tail hold no frame. Read the fewest blocks.
    if (blocks.length - tail - head < end - start) {
      start = head;
      end = blocks.length - tail;
      if (start === end) return -1;
    }
  }
  for (let index = start; index < end; index += 1) if (isFramedBlock(blocks[index]!)) return index;
  return -1;
}

function isFramedBlock(block: OoxmlElement): boolean {
  return (
    block.kind === 'paragraph' &&
    block.children.some(
      (child) =>
        child.kind === 'paragraphProperties' &&
        child.children.some((property) => property.localName === 'framePr')
    )
  );
}

/** Each shared frame contributes one exclusion, regardless of its paragraph count. */
export function addParagraphFrameExclusions(
  pages: readonly Pick<PageRecord, 'fragments' | 'anchoredDrawings'>[],
  existing: ReadonlyMap<number, readonly ExclusionZone[]>,
  columns: ExclusionColumnLayout
): ReadonlyMap<number, readonly ExclusionZone[]> {
  let result: Map<number, readonly ExclusionZone[]> | undefined;
  for (const [pageIndex, page] of pages.entries()) {
    const groups = new Set<string>();
    let pictureAnchors: Set<string> | undefined;
    let zones: ExclusionZone[] | undefined;
    for (const block of page.fragments) {
      if (block.kind !== 'paragraph') continue;
      const frame = block.positionedFrame;
      if (!frame || groups.has(frame.groupId)) continue;
      // A picture-only frame with w:wrap="none" and wp:wrapNone
      // (CT_FramePr §17.3.1.11, CT_WrapNone §20.4.2.15) has no text
      // band of its own. Its picture already has a paint layer.
      if (
        frame.wrap === 'none' &&
        block.lines.every(
          (line) => !line.drawings?.length && !line.spans.some((span) => span.text.trim())
        )
      ) {
        pictureAnchors ??= new Set(
          page.anchoredDrawings?.map((drawing) => drawing.anchorParagraphId)
        );
        if (pictureAnchors.has(block.paragraphId)) continue;
      }
      groups.add(frame.groupId);
      const box = frame.box;
      const column = frame.columnIndex;
      const left = columns.columnLefts?.[column] ?? 0;
      const width = columns.columnWidths?.[column] ?? columns.contentWidth;
      const zone = paragraphFrameZone({
        box,
        passage: block.framePassage,
        wrap: frame.wrap,
        hSpace: frame.hSpace,
        vSpace: frame.vSpace,
        groupId: frame.groupId,
        anchorId: frame.anchorId,
        sourceOrder: frame.sourceOrder,
        pageFramed: frame.pageFramed === true,
        columnIndex: column,
        left,
        width,
      });
      const anchorTop = page.fragments.find((fragment) =>
        fragment.kind === 'paragraph'
          ? fragment.paragraphId === frame.anchorId && !fragment.outOfFlow
          : fragment.kind === 'table' && fragment.tableId === frame.anchorId
      )?.box.y;
      zones ??= [...(existing.get(pageIndex) ?? [])];
      zones.push(
        frame.pageFramed && anchorTop !== undefined ? { ...zone, frameAnchorTop: anchorTop } : zone
      );
    }
    if (zones) {
      result ??= new Map(existing);
      result.set(pageIndex, zones);
    }
  }
  return result ?? existing;
}

/** The exclusion one text frame keeps from text, in the coordinates of its column's band. */
export function paragraphFrameZone(frame: {
  readonly box: LayoutBox;
  readonly passage?: ParagraphFragmentRecord['framePassage'];
  readonly wrap: ParagraphFrameWrap;
  readonly hSpace: number;
  readonly vSpace: number;
  readonly groupId: string;
  readonly anchorId: string;
  readonly sourceOrder: number;
  /** Positioned from the page or the margin: the band holds when earlier text reflows. */
  readonly pageFramed: boolean;
  readonly columnIndex: number;
  readonly left: number;
  readonly width: number;
}): ExclusionZone {
  const { left, width, passage } = frame;
  const box =
    passage && (passage.dx || passage.dy)
      ? { ...frame.box, x: frame.box.x + passage.dx, y: frame.box.y + passage.dy }
      : frame.box;
  const distances = {
    left: frame.hSpace,
    right: frame.hSpace,
    top: frame.vSpace,
    bottom: frame.vSpace,
  };
  const fullWidth =
    box.x - frame.hSpace <= left && box.x + box.width + frame.hSpace >= left + width;
  const beside =
    frame.wrap === 'auto' ||
    frame.wrap === 'around' ||
    frame.wrap === 'tight' ||
    frame.wrap === 'through';
  // A text frame has rectangular bounds even with tight or through wrapping.
  // Text can resume at its bottom edge without stepping by whole lines.
  return {
    minPassagePt: passage?.minWidth,
    sourceKind: 'frame',
    sourceOrder: frame.sourceOrder,
    drawingNodeId: `frame:${frame.groupId}`,
    anchorParagraphId: frame.anchorId,
    anchorModelStart: 0,
    ...(frame.pageFramed ? { pageFramedBand: true } : {}),
    paintLayer: 'inFront',
    relativeHeight: 0,
    allowOverlap: true,
    columnIndex: frame.columnIndex,
    y: box.y,
    verticalBand: {
      x: box.x - frame.hSpace,
      y: box.y - frame.vSpace,
      width: box.width + 2 * frame.hSpace,
      height: box.height + 2 * frame.vSpace,
    },
    input: {
      mode: !beside || fullWidth ? 'topAndBottom' : 'square',
      contentBounds: box,
      polygon: null,
      clipPolygon: null,
      wrapDistances: distances,
      effectInsets: { left: 0, right: 0, top: 0, bottom: 0 },
      textSide: 'bothSides',
      contentLeft: left,
      contentRight: left + width,
    },
  };
}

/**
 * Whether a text-anchored frame grew around a table. When a page cannot hold both, its
 * paragraphs return to the text flow, or they would paint below the page.
 */
function holdsFloatingTable(page: PageRecord, block: ParagraphFragmentRecord): boolean {
  const frame = block.positionedFrame!;
  if (frame.pageFramed || block.clipToBox || frame.box.height < page.contentBox.height)
    return false;
  const bottom = frame.box.y + frame.box.height;
  return page.fragments.some(
    (fragment) =>
      fragment.kind === 'table' &&
      fragment.floatingWrap?.anchorId === frame.anchorId &&
      fragment.box.y >= frame.box.y - 0.001 &&
      fragment.box.y + fragment.box.height <= bottom + 0.001
  );
}

/** A full-width exclusion must leave some vertical room for its anchor on a fresh page. */
export function unplaceableParagraphFrameIds(
  pages: readonly PageRecord[],
  allFrames = false
): ReadonlySet<string> {
  const refused = new Set<string>();
  for (const page of pages) {
    const groups = new Set<string>();
    const capsByAnchor = new Map<string, string>();
    for (const block of page.fragments) {
      if (block.kind !== 'paragraph' || !block.positionedFrame) continue;
      const frame = block.positionedFrame;
      if (frame.dropCapLines !== undefined) {
        const previous = capsByAnchor.get(frame.anchorId);
        if (previous) {
          groups.add(previous);
          groups.add(frame.groupId);
        }
        capsByAnchor.set(frame.anchorId, frame.groupId);
      }
      // A page-height frame also blocks its anchor if neither side can fit text.
      const x = frame.box.x + (block.framePassage?.dx ?? 0);
      const left = x - frame.hSpace;
      const right = page.contentBox.width - x - frame.box.width - frame.hSpace;
      const side = Math.max(left, right);
      const blocking =
        !['auto', 'around', 'tight', 'through'].includes(frame.wrap) ||
        side <= 0 ||
        (side < page.contentBox.width && side < (block.framePassage?.minWidth ?? 0) - 0.001);
      const top = frame.box.y + (block.framePassage?.dy ?? 0) - frame.vSpace;
      const bottom = top + frame.box.height + 2 * frame.vSpace;
      if (
        allFrames ||
        (frame.dropCapLines !== undefined &&
          (!frame.anchorId || bottom > page.contentBox.height + 0.001)) ||
        ((blocking || holdsFloatingTable(page, block)) &&
          bottom > 0 &&
          top < page.contentBox.height &&
          frame.box.height + 2 * frame.vSpace >= page.contentBox.height - 0.001)
      )
        groups.add(frame.groupId);
    }
    for (const block of page.fragments) {
      if (
        block.kind === 'paragraph' &&
        block.positionedFrame &&
        groups.has(block.positionedFrame.groupId)
      )
        refused.add(block.paragraphId);
    }
  }
  return refused;
}
