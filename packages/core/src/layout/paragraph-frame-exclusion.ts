// Text frames share bounded scanline reflow with drawings and floating tables.
import type { OoxmlElement } from '@docx-editor.dev/core/store';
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

/** Cheap admission check; unsupported frames produce no zones during collection. */
export function hasParagraphFrames(
  blocks: readonly OoxmlElement[],
  styles: StyleCascadeTable | undefined
): boolean {
  if (styles && hasStyleFrames(styles)) return true;
  let framed = framedBlockLists.get(blocks);
  if (framed === undefined) {
    framed = blocks.some(
      (block) =>
        block.kind === 'paragraph' &&
        block.children.some(
          (child) =>
            child.kind === 'paragraphProperties' &&
            child.children.some((property) => property.localName === 'framePr')
        )
    );
    framedBlockLists.set(blocks, framed);
  }
  return framed;
}

/** Whether a block list holds a framed paragraph, by list; the blocks never change. */
const framedBlockLists = new WeakMap<readonly OoxmlElement[], boolean>();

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
        (blocking &&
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
