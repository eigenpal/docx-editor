// Checkpoint lifecycle for one body-flow pass. Placement remains locally mutable; only
// immutable snapshots cross pass boundaries. Solvers and tail-shift policy stay outside.

import type { AnchoredDrawingRecord } from './drawing-layout.ts';
import { sameLineMoves, type EarlierLineMoves } from './earlier-line-moves.ts';
import type { FlowCheckpoint } from './layout-session.ts';
import { samePendingParagraphFrames, type ParagraphFrameFlow } from './paragraph-frame-flow.ts';
import { sameRaisedPictureMoves, type createRaisedPictureTables } from './raised-picture-tables.ts';
import type { BlockFragmentRecord } from './semantic-records.ts';
import { sameHeldTablePages, type TextTableCarry } from './table-text-carry.ts';
import {
  NO_DEFERRED_DRAWINGS,
  NO_DEFER_COUNTS,
  sameAnchoredDrawings,
  sameDeferCounts,
  sameFragments,
} from './semantic-fragment-signature.ts';
import {
  samePositionedTableCheckpoints,
  type positionedTableFlow,
  type PositionedTableAnchorSignal,
} from './table-float-position.ts';

/**
 * First checkpoint at or beyond a page, or the length when no checkpoint is there.
 * The body pass records completed pages before each block and after the last block.
 * These counts never decrease, even when a block spans several pages. The block
 * immediately before the first matching checkpoint can still extend onto that page.
 */
export function firstCheckpointAtPage(
  checkpoints: readonly FlowCheckpoint[],
  page: number
): number {
  let lo = 0;
  let hi = checkpoints.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (checkpoints[mid]!.pageCount < page) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** A block can start before the first page that it changes. */
export function resumeLimitBeforePage(
  checkpoints: readonly FlowCheckpoint[],
  page: number
): number {
  return Math.max(0, firstCheckpointAtPage(checkpoints, page) - 1);
}

/** Mutable placement values held by the body pass, independent of pending story owners. */
export interface FlowCheckpointPlacement {
  pageCount: number;
  pageFragments: BlockFragmentRecord[];
  pendingAnchoredDrawings: AnchoredDrawingRecord[];
  deferredAnchoredDrawings: AnchoredDrawingRecord[];
  cursorY: number;
  lineCounter: number;
  previousSpaceAfter: number;
  flowColumnIndex: number;
  /** A trailing page break kept the section mark, the next block, on the open sheet. */
  markOnBreakSheet: boolean;
}

interface FlowCheckpointDependencies {
  readonly paragraphFrames: ParagraphFrameFlow;
  readonly positionedFlow: ReturnType<typeof positionedTableFlow>;
  readonly pendingFloatIds: Set<string>;
  readonly floatSignals: PositionedTableAnchorSignal[];
  readonly anchorPageDeferCounts: Map<string, number>;
  /** Fragments of a broken text-anchored table held for later pages (`table-text-carry.ts`). */
  readonly textCarry: TextTableCarry;
  /** The table moves that later pictures of the open page leave out of their place. */
  readonly raisedPictures: ReturnType<typeof createRaisedPictureTables>;
  /** How far later objects moved the lines of the open page. */
  readonly lineMoves: EarlierLineMoves;
}

/** Owns capture, restoration and convergence for one pass's complete checkpoint state. */
export class FlowCheckpointOwner {
  constructor(private readonly dependencies: FlowCheckpointDependencies) {}

  capture(state: FlowCheckpointPlacement): FlowCheckpoint {
    const {
      paragraphFrames,
      positionedFlow,
      pendingFloatIds,
      floatSignals,
      anchorPageDeferCounts,
      textCarry,
    } = this.dependencies;
    const heldTablePages = textCarry.checkpoint();
    const raisedPictureMoves = this.dependencies.raisedPictures.checkpoint(state.pageCount);
    const lineMoves = this.dependencies.lineMoves.checkpoint(state.pageCount);
    return {
      ...(heldTablePages ? { heldTablePages } : {}),
      ...(state.markOnBreakSheet ? { markOnBreakSheet: true as const } : {}),
      ...(raisedPictureMoves ? { raisedPictureMoves } : {}),
      ...(lineMoves ? { lineMoves } : {}),
      pageCount: state.pageCount,
      pageFragments: [...state.pageFragments],
      pendingAnchoredDrawings: [...state.pendingAnchoredDrawings],
      pendingParagraphFrames: paragraphFrames.checkpoint(),
      deferredAnchoredDrawings:
        state.deferredAnchoredDrawings.length > 0
          ? [...state.deferredAnchoredDrawings]
          : NO_DEFERRED_DRAWINGS,
      anchorPageDeferCounts:
        anchorPageDeferCounts.size > 0 ? new Map(anchorPageDeferCounts) : NO_DEFER_COUNTS,
      ...positionedFlow.checkpoint(pendingFloatIds, floatSignals),
      cursorY: state.cursorY,
      lineCounter: state.lineCounter,
      previousSpaceAfter: state.previousSpaceAfter,
      flowColumnIndex: state.flowColumnIndex,
    };
  }

  /** Restore pending owners and return fresh mutable collections for resumed placement. */
  restore(checkpoint: FlowCheckpoint): FlowCheckpointPlacement {
    const {
      paragraphFrames,
      positionedFlow,
      pendingFloatIds,
      floatSignals,
      anchorPageDeferCounts,
      textCarry,
    } = this.dependencies;
    textCarry.restore(checkpoint.heldTablePages);
    this.dependencies.raisedPictures.restore(checkpoint.pageCount, checkpoint.raisedPictureMoves);
    this.dependencies.lineMoves.restore(checkpoint.pageCount, checkpoint.lineMoves);
    paragraphFrames.restore(checkpoint.pendingParagraphFrames);
    anchorPageDeferCounts.clear();
    for (const [id, count] of checkpoint.anchorPageDeferCounts)
      anchorPageDeferCounts.set(id, count);
    positionedFlow.restore(checkpoint, pendingFloatIds, floatSignals);
    return {
      pageCount: checkpoint.pageCount,
      pageFragments: [...checkpoint.pageFragments],
      pendingAnchoredDrawings: [...checkpoint.pendingAnchoredDrawings],
      deferredAnchoredDrawings: [...checkpoint.deferredAnchoredDrawings],
      cursorY: checkpoint.cursorY,
      lineCounter: checkpoint.lineCounter,
      previousSpaceAfter: checkpoint.previousSpaceAfter,
      flowColumnIndex: checkpoint.flowColumnIndex,
      markOnBreakSheet: checkpoint.markOnBreakSheet === true,
    };
  }
}

/**
 * Compare in-page flow, reusing the current block's captured snapshot rather than copying
 * prefixes again. Page count is handled by the tail-shift policy; line count is restore-only.
 * Pure comparison also keeps speculative passes independent of the active mutable owners.
 */
export function flowCheckpointsMatch(mark: FlowCheckpoint, current: FlowCheckpoint): boolean {
  return (
    mark.cursorY === current.cursorY &&
    mark.previousSpaceAfter === current.previousSpaceAfter &&
    mark.flowColumnIndex === current.flowColumnIndex &&
    mark.markOnBreakSheet === current.markOnBreakSheet &&
    sameFragments(mark.pageFragments, current.pageFragments) &&
    samePendingParagraphFrames(mark.pendingParagraphFrames, current.pendingParagraphFrames) &&
    sameAnchoredDrawings(mark.pendingAnchoredDrawings, current.pendingAnchoredDrawings) &&
    sameAnchoredDrawings(mark.deferredAnchoredDrawings, current.deferredAnchoredDrawings) &&
    sameDeferCounts(mark.anchorPageDeferCounts, current.anchorPageDeferCounts) &&
    samePositionedTableCheckpoints(mark, current) &&
    sameHeldTablePages(mark.heldTablePages, current.heldTablePages) &&
    sameRaisedPictureMoves(mark.raisedPictureMoves, current.raisedPictureMoves) &&
    sameLineMoves(mark.lineMoves, current.lineMoves)
  );
}
