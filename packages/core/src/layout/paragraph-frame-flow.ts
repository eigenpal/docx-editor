import { shiftInlineDrawingRecord, clipInlineDrawingRecordToRegion } from './drawing-layout.ts';
import { hasCompatibilityRule } from './compatibility/compatibility-rules.ts';
import { alignDropCap } from './paragraph-drop-cap.ts';
import { sha256FontBytes } from '../store/package/sha256.ts';
import { framedTokenJoin } from './layout-cache.ts';
import type { ExclusionZone } from './drawing-exclusion.ts';
import { paragraphFrameZone } from './paragraph-frame-exclusion.ts';
import {
  paragraphFrameOrigin,
  positionParagraphFrame,
  type ParagraphFrame,
  type ParagraphFrameOrigins,
} from './paragraph-frame.ts';
import { fragmentSignature } from './semantic-fragment-signature.ts';
import type { LineRecord, ParagraphFragmentRecord } from './semantic-records.ts';
import { movedListMarker } from './list-marker-move.ts';

function shiftFragmentX(
  fragment: ParagraphFragmentRecord,
  dx: number,
  width: number
): ParagraphFragmentRecord {
  const move = <T extends { readonly x: number }>(box: T): T => ({ ...box, x: box.x + dx });
  return {
    ...fragment,
    box: { ...fragment.box, width },
    ...(fragment.shadingBox
      ? {
          shadingBox: { ...fragment.shadingBox, width: Math.max(fragment.shadingBox.width, width) },
        }
      : {}),
    ...(fragment.marker ? { marker: movedListMarker(fragment.marker, move) } : {}),
    lines: fragment.lines.map((line) => ({
      ...line,
      box: { ...line.box, width },
      contentX: line.contentX + dx,
      spans: line.spans.map((span) => ({ ...span, box: move(span.box) })),
      ...(line.drawings
        ? { drawings: line.drawings.map((drawing) => shiftInlineDrawingRecord(drawing, dx, 0)) }
        : {}),
    })),
  };
}

/**
 * The width of a one-line frame paragraph's content, its indents included, with the line moved
 * to the left indent. Undefined for several lines or no measurable content.
 */
export function shrinkSingleLineFrame(
  fragment: ParagraphFragmentRecord
): { readonly width: number; readonly fragment: ParagraphFragmentRecord } | undefined {
  const line = fragment.lines.length === 1 ? fragment.lines[0]! : undefined;
  if (!line) return undefined;
  let right = Number.NEGATIVE_INFINITY;
  for (const span of line.spans) right = Math.max(right, span.box.x + span.box.width);
  for (const drawing of line.drawings ?? []) right = Math.max(right, drawing.advanceEnd);
  const content = right - line.contentX;
  if (!Number.isFinite(content) || content <= 0) return undefined;
  const leftIndent = line.box.x - fragment.box.x;
  const rightIndent = fragment.box.x + fragment.box.width - (line.box.x + line.box.width);
  const width = leftIndent + content + Math.max(0, rightIndent);
  if (width >= fragment.box.width) return undefined;
  const dx = line.box.x - line.contentX;
  const shifted = shiftFragmentX(fragment, dx, width);
  return {
    width,
    fragment: {
      ...shifted,
      lines: shifted.lines.map((moved) => ({ ...moved, box: { ...moved.box, width: content } })),
    },
  };
}

export interface PendingParagraphFrame {
  readonly frame: ParagraphFrame;
  readonly fragment: ParagraphFragmentRecord;
  readonly groupId: string;
  readonly sourceOrder: number;
  readonly sourceIndex: number;
}

/** Frames and their next ordinary anchor share flow dependencies, including intervening tables. */
export function paragraphFrameFlowKeys(
  keys: string[],
  blocks: readonly { readonly kind: string; readonly frame?: ParagraphFrame }[]
): string[] {
  let out = keys;
  let start = -1;
  for (let index = 0; index <= blocks.length; index++) {
    const block = blocks[index];
    if (block?.frame && start < 0) start = index;
    if (start < 0 || (block && (block.frame || block.kind !== 'paragraph'))) continue;
    const end = Math.min(index, keys.length - 1);
    // Bound each member key even when a reconstructed page has thousands of frames.
    const token = sha256FontBytes(
      new TextEncoder().encode(framedTokenJoin(keys.slice(start, end + 1)))
    );
    if (out === keys) out = [...keys];
    for (let member = start; member <= end; member++)
      out[member] = framedTokenJoin([keys[member]!, token]);
    start = -1;
  }
  return out;
}

/** Immutable prefix shared by every checkpoint; one node per pending paragraph. */
export interface PendingParagraphFrames {
  readonly item: PendingParagraphFrame;
  readonly previous: PendingParagraphFrames | undefined;
  readonly length: number;
  readonly signature: string;
}

export function samePendingParagraphFrames(
  left: PendingParagraphFrames | undefined,
  right: PendingParagraphFrames | undefined
): boolean {
  return left === right || (left?.length === right?.length && left?.signature === right?.signature);
}

// w:hRule on w:framePr (CT_FramePr, ECMA-376 Part 1 §17.3.1.11;
// ST_HeightRule, §17.18.37) applies to the whole group of adjacent paragraphs.
function frameHeight(frame: ParagraphFrame, content: number): number {
  if (frame.heightRule === 'exact') return frame.height!;
  return frame.heightRule === 'atLeast' ? Math.max(content, frame.height ?? 0) : content;
}

type AnchorPictures = (
  index: number,
  paragraph: ParagraphFragmentRecord,
  box: ParagraphFragmentRecord['box']
) => void;

/** The page and column can change between measuring the anchor and placing the frame. */
interface FramePlacement {
  origins: (y: number, top?: number) => ParagraphFrameOrigins;
  columnIndex: () => number;
  onPageParityRead: () => void;
  anchorPictures: AnchorPictures;
  publishFragment: (fragment: ParagraphFragmentRecord) => void;
}

/** The narrowest passage beside a frame that takes text, where the legacy inch does not apply. */
export const MODERN_FRAME_PASSAGE_PT = 18;

/** The minimum passage and offsets for text beside a frame; undefined when no text goes there. */
export function passageBesideFrame(
  frame: ParagraphFrame,
  minWidth: number
): ParagraphFragmentRecord['framePassage'] {
  if (frame.dropCapLines || frame.wrap === 'none' || frame.wrap === 'notBeside') return undefined;
  // For wrapping beside w:framePr, nonzero x and y (ST_SignedTwipsMeasure,
  // 17.18.81) count from one twip before the origin. Text-relative y
  // starts at zero. Alignment overrides the numeric offset.
  return {
    minWidth,
    dx: frame.x ? -1 / 20 : 0,
    dy: frame.y && !frame.yAlign && frame.verticalAnchor !== 'text' ? -1 / 20 : 0,
  };
}

/** Local frame paragraphs wait for the actual page and origin of their next regular paragraph. */
export class ParagraphFrameFlow {
  private pending: PendingParagraphFrames | undefined;

  private readonly minPassage: number;

  constructor(compatibilityMode?: number) {
    // w:framePr (CT_FramePr, ECMA-376 Part 1, 17.3.1.11) and w:wrap
    // (ST_Wrap, 17.18.104) allow text in the remaining space. The minimum
    // is a layout convention. Older modes require an inch, later ones a quarter.
    this.minPassage = hasCompatibilityRule(compatibilityMode, 'legacyFramePassage')
      ? 72
      : MODERN_FRAME_PASSAGE_PT;
  }

  private passage(frame: ParagraphFrame) {
    return passageBesideFrame(frame, this.minPassage);
  }

  checkpoint(): PendingParagraphFrames | undefined {
    return this.pending;
  }
  restore(pending: PendingParagraphFrames | undefined): void {
    this.pending = pending;
  }
  same(pending: PendingParagraphFrames | undefined): boolean {
    return samePendingParagraphFrames(this.pending, pending);
  }

  start(
    frame: ParagraphFrame,
    previousParagraphId: string | undefined
  ): { cursorY: number; previousSpaceAfter: number; groupId?: string } {
    const last = this.pending?.item;
    return last &&
      last.fragment.paragraphId === previousParagraphId &&
      last.frame.token === frame.token
      ? {
          cursorY: last.fragment.box.y + last.fragment.box.height,
          previousSpaceAfter: last.fragment.spacing.after,
          groupId: last.groupId,
        }
      : { cursorY: 0, previousSpaceAfter: 0 };
  }

  add(
    frame: ParagraphFrame,
    fragment: ParagraphFragmentRecord,
    groupId = fragment.paragraphId,
    sourceOrder = 0
  ): void {
    const last = this.pending?.item;
    const group = last?.groupId === groupId ? last : undefined;
    const item = {
      frame,
      fragment,
      groupId,
      sourceIndex: sourceOrder,
      sourceOrder: group?.sourceOrder ?? sourceOrder,
    };
    const signature = sha256FontBytes(
      new TextEncoder().encode(
        framedTokenJoin([
          this.pending?.signature ?? '',
          frame.token,
          groupId,
          String(item.sourceOrder),
          fragmentSignature(fragment),
        ])
      )
    );
    this.pending = {
      item,
      previous: this.pending,
      length: (this.pending?.length ?? 0) + 1,
      signature,
    };
  }

  placement(at: FramePlacement) {
    return {
      anchorZones: (zones: readonly ExclusionZone[], id: string, y: number, top: number) =>
        this.pending
          ? this.anchorZones(zones, at.origins(y, top), id, at.columnIndex(), at.onPageParityRead)
          : zones,
      publishParagraphFrames: (
        id: string,
        y: number,
        lines: readonly LineRecord[] = [],
        top?: number
      ) => {
        if (!this.pending) return;
        for (const fragment of this.publish(
          at.origins(y, top),
          id,
          at.columnIndex(),
          lines,
          at.onPageParityRead,
          at.anchorPictures
        ))
          at.publishFragment(fragment);
      },
    };
  }

  /**
   * A text-relative w:framePr (CT_FramePr, §17.3.1.11; ST_VAnchor, §17.18.100)
   * travels with its anchor. The previous pass can have its exclusion on a different
   * page. Measure the anchor with the frame here too, or the two pages can alternate.
   */
  private anchorZones(
    existing: readonly ExclusionZone[],
    origins: ParagraphFrameOrigins,
    anchorId: string,
    columnIndex: number,
    onPageParityRead: () => void
  ): readonly ExclusionZone[] {
    const known = new Set(existing.map((zone) => zone.drawingNodeId));
    const added: ExclusionZone[] = [];
    let content = 0;
    for (let node = this.pending; node; node = node.previous) {
      const { frame, groupId, sourceOrder, fragment } = node.item;
      content = Math.max(content, fragment.box.y + fragment.box.height);
      if (node.previous?.item.groupId === groupId) continue;
      const height = frameHeight(frame, content);
      content = 0;
      // Drop caps and fitted widths need the final lines. A picture can have
      // its own paint layer and no text exclusion (w:wrap, ST_Wrap, §17.18.104).
      if (
        frame.verticalAnchor !== 'text' ||
        frame.dropCapLines ||
        frame.autoWidth ||
        (frame.wrap === 'none' &&
          !fragment.lines.some((line) => line.spans.some((span) => span.text.trim()))) ||
        known.has(`frame:${groupId}`)
      )
        continue;
      if (frame.xAlign === 'inside' || frame.xAlign === 'outside') onPageParityRead();
      const size = { width: frame.width, height };
      added.push(
        paragraphFrameZone({
          box: { ...paragraphFrameOrigin(frame, origins, size), ...size },
          passage: this.passage(frame),
          wrap: frame.wrap,
          hSpace: frame.hSpace,
          vSpace: frame.vSpace,
          groupId,
          sourceOrder,
          anchorId,
          pageFramed: false,
          columnIndex,
          left: origins.text.x,
          width: origins.text.width,
        })
      );
    }
    return added.length ? [...existing, ...added.reverse()] : existing;
  }

  /** Reserve the cap's full occupied line band before placing its anchor paragraph. */
  requiredAnchorBand(
    lines: readonly { readonly height: number; readonly exclusionSkipBefore?: number }[]
  ): number {
    let count = 0;
    for (let node = this.pending; node; node = node.previous)
      count = Math.max(count, node.item.frame.dropCapLines ?? 0);
    let height = 0;
    for (let index = 0; index < count; index++) {
      const line = lines[Math.min(index, lines.length - 1)];
      height += (line?.height ?? 0) + (line?.exclusionSkipBefore ?? 0);
    }
    return height;
  }

  publish(
    origins: ParagraphFrameOrigins,
    anchorId: string,
    columnIndex: number,
    anchorLines: readonly LineRecord[] = [],
    onPageParityRead?: () => void,
    anchorPictures?: AnchorPictures
  ): ParagraphFragmentRecord[] {
    if (!this.pending) return [];
    const pending = new Array<PendingParagraphFrame>(this.pending.length);
    for (let node: PendingParagraphFrames | undefined = this.pending; node; node = node.previous)
      pending[node.length - 1] = node.item;
    if (pending.some(({ frame }) => frame.xAlign === 'inside' || frame.xAlign === 'outside')) {
      onPageParityRead?.();
    }
    const members = new Map<string, number>();
    for (const item of pending) members.set(item.groupId, (members.get(item.groupId) ?? 0) + 1);
    const locals = pending.map((item) => {
      if (item.frame.dropCapLines)
        return {
          item,
          width: item.frame.width,
          fragment: alignDropCap(
            item.fragment,
            item.frame.dropCapLines,
            anchorLines,
            origins.text.y
          ).fragment,
        };
      // An auto-width frame of one single-line paragraph shrinks to that line.
      const fitted =
        item.frame.autoWidth && members.get(item.groupId) === 1
          ? shrinkSingleLineFrame(item.fragment)
          : undefined;
      return fitted
        ? { item, width: fitted.width, fragment: fitted.fragment }
        : { item, width: item.frame.width, fragment: item.fragment };
    });
    const localGroups = new Map<
      string,
      {
        frame: ParagraphFrame;
        width: number;
        contentHeight: number;
        height: number;
      }
    >();
    for (const { item, fragment, width } of locals) {
      const group = localGroups.get(item.groupId);
      const bottom = fragment.box.y + fragment.box.height;
      if (group) {
        group.width = Math.max(group.width, width);
        group.contentHeight = Math.max(group.contentHeight, bottom);
      } else {
        localGroups.set(item.groupId, {
          frame: item.frame,
          width,
          contentHeight: bottom,
          height: 0,
        });
      }
    }
    const groups = new Map<string, { x: number; y: number; width: number; height: number }>();
    for (const [groupId, group] of localGroups) {
      group.height = frameHeight(group.frame, group.contentHeight);
      const origin = paragraphFrameOrigin(group.frame, origins, group);
      groups.set(groupId, { ...origin, width: group.width, height: group.height });
    }
    const positioned = locals.map(({ item, fragment: source }) => {
      const group = localGroups.get(item.groupId)!;
      let local = source;
      const ownWidth = locals.find((local) => local.item === item)!.width;
      if (item.frame.autoWidth && group.width > ownWidth) {
        const extra = group.width - ownWidth;
        const dx =
          local.alignment === 'right' ? extra : local.alignment === 'center' ? extra / 2 : 0;
        local = shiftFragmentX(local, dx, local.box.width + extra);
      }
      const fragment = positionParagraphFrame(local, item.frame, origins, group);
      return { item, fragment };
    });
    this.pending = undefined;
    return positioned.map(({ item, fragment }) => {
      const positionedFrame = {
        anchorId,
        columnIndex,
        groupId: item.groupId,
        sourceOrder: item.sourceOrder,
        ...(item.frame.dropCapLines ? { dropCapLines: item.frame.dropCapLines } : {}),
        wrap: item.frame.wrap,
        hSpace: item.frame.hSpace,
        vSpace: item.frame.vSpace,
        box: groups.get(item.groupId)!,
        ...(item.frame.verticalAnchor === 'text' ? {} : { pageFramed: true as const }),
      };
      if (item.frame.heightRule === 'exact')
        anchorPictures?.(item.sourceIndex, fragment, positionedFrame.box);
      const placed = { ...fragment, positionedFrame, framePassage: this.passage(item.frame) };
      return item.frame.heightRule === 'exact'
        ? clipFrameParagraph(placed, positionedFrame)
        : placed;
    });
  }
}

/** Clip to the final frame rectangle, including after the frame receives a table. */
export function clipFrameParagraph(
  fragment: ParagraphFragmentRecord,
  positionedFrame: NonNullable<ParagraphFragmentRecord['positionedFrame']>
): ParagraphFragmentRecord {
  return {
    ...fragment,
    clipToBox: true,
    box: positionedFrame.box,
    positionedFrame,
    lines: fragment.lines.map((line) =>
      line.drawings?.length
        ? {
            ...line,
            drawings: line.drawings.map((drawing) =>
              clipInlineDrawingRecordToRegion(drawing, positionedFrame.box)
            ),
          }
        : line
    ),
  };
}
