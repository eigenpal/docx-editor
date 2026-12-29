// An in-flow table under a picture that is anchored after it.
//
// A floating picture (`wp:anchor`, CT_Anchor, ECMA-376 Part 1 §20.4.2.3) can stand above its own
// paragraph: a negative `wp:posOffset` (ST_PositionOffset, §20.4.3.3) in `wp:positionV` (CT_PosV,
// §20.4.2.11), or a page or margin frame (ST_RelFromV, §20.4.3.5). When its wrap band reaches a
// table (`w:tbl`, CT_Tbl, §17.4.37) before that paragraph, the whole table moves below the band,
// or beside it when a passage holds the table. `table-float-collision.ts` places the table; this
// module says which pictures reach it.
//
// The table takes the picture's paragraph along. The picture keeps the place its paragraph gives
// it without that move, so it does not follow the table down (`pushOf`). A checkpoint holds the
// moves of the open page, so a pass that resumes after the table still leaves them out.
//
// Only a table that opens on the page and still ends on it moves. When the move sends the picture
// to another page, nothing holds the table there any more: the reflow refuses that picture and
// settles again (`RaisedPictureRefusals`).
//
// Not covered: several text columns, and pictures anchored in another table's cell.

import { hasCompatibilityRule } from './compatibility/compatibility-rules.ts';
import { anchoredDrawingAtomsInParagraph } from './drawing-atom-walk.ts';
import type { ExclusionZone } from './drawing-exclusion.ts';
import type { InlineDrawingLayoutContext } from './drawing-layout.ts';
import type { PreparedBlock } from './section-prepass-types.ts';
import type { PageRecord } from './semantic-records.ts';

const EPSILON = 0.001;
/** Settles that each add refusals before a last one refuses every raised picture. */
const MAX_REFUSAL_ROUNDS = 3;

/** How a picture anchored after a table reaches back to it. */
export interface RaisedPictureReach {
  /** The band moves the table only when it crosses the table's first row. */
  readonly firstRowOnly: boolean;
}

/** What an in-flow table asks about the pictures anchored after it. */
export interface RaisedPictureHook {
  /** How the picture of `zone` reaches back to the table `tableId`, if it does. */
  reachOf(zone: ExclusionZone, tableId: string): RaisedPictureReach | undefined;
  /** The bands of `zones` moved the table's top on the open page from `from` to `to`. */
  moved(tableId: string, from: number, to: number, zones: readonly ExclusionZone[]): void;
}

/** One table's move on the open page, and the paragraphs of the pictures that caused it. */
interface RaisedPictureMove {
  readonly tableId: string;
  readonly from: number;
  readonly to: number;
  readonly anchorIds: readonly string[];
}

/** The moves of the open page, oldest first. */
export type RaisedPictureMoves = readonly RaisedPictureMove[];

/** The pictures one settle no longer lets move a table, by page. */
export interface RaisedPictureRefusals {
  /** A pass starts: the moves of the pass before it no longer count. */
  beginPass(): void;
  allows(pageIndex: number, drawingNodeId: string): boolean;
  note(pageIndex: number, drawingNodeId: string): void;
  /** Refuses each picture that moved a table on a page of `pages` it left; true for a new one. */
  refuseDeparted(pages: readonly PageRecord[]): boolean;
  /** The refusals of the settle that follows this one. */
  next(): RaisedPictureRefusals;
  readonly any: boolean;
}

export function createRaisedPictureRefusals(
  refused: Set<string> = new Set(),
  round = 0
): RaisedPictureRefusals {
  const refusesAll = round >= MAX_REFUSAL_ROUNDS;
  const moved = new Map<string, { readonly pageIndex: number; readonly drawingNodeId: string }>();
  const keyOf = (pageIndex: number, drawingNodeId: string) => `${pageIndex}:${drawingNodeId}`;
  return {
    beginPass: () => moved.clear(),
    allows: (pageIndex, drawingNodeId) =>
      !refusesAll && !refused.has(keyOf(pageIndex, drawingNodeId)),
    note: (pageIndex, drawingNodeId) =>
      void moved.set(keyOf(pageIndex, drawingNodeId), { pageIndex, drawingNodeId }),
    refuseDeparted(pages) {
      let added = false;
      for (const [key, { pageIndex, drawingNodeId }] of moved) {
        const drawings = pages[pageIndex]?.anchoredDrawings;
        if (drawings?.some((drawing) => drawing.drawingNodeId === drawingNodeId)) continue;
        refused.add(key);
        added = true;
      }
      return added;
    },
    next: () => createRaisedPictureRefusals(new Set(refused), round + 1),
    get any() {
      return refusesAll || refused.size > 0;
    },
  };
}

/** The raised pictures of one layout of a body flow. */
export function createRaisedPictureTables(
  options: {
    readonly inlineDrawingLayout?: InlineDrawingLayoutContext;
    readonly compatibilityMode?: number;
    /** Negative while the reflow places anchors before any band reaches back. */
    readonly drawingExclusionPass?: number;
    readonly raisedPictureRefusals?: RaisedPictureRefusals;
  },
  prepared: readonly PreparedBlock[],
  columnCount: number,
  /** Index of the page being filled. */
  openPage: () => number
) {
  const drawingLayout = options.inlineDrawingLayout;
  const refusals = options.raisedPictureRefusals;
  const movesWholeTable = hasCompatibilityRule(
    options.compatibilityMode,
    'raisedPictureMovesWholeTable'
  );
  // Moves by page, so a paragraph asks only for the page it is placed on.
  const pageMoves = new Map<number, RaisedPictureMove[]>();
  let blockIndex: Map<string, number> | undefined;
  /** The block index of a body paragraph or table. A block in a cell or a frame has none. */
  const indexOf = (id: string): number | undefined => {
    if (!blockIndex) {
      blockIndex = new Map();
      for (const [index, entry] of prepared.entries())
        if (entry.kind === 'table') blockIndex.set(entry.table.id, index);
        else if (entry.kind === 'paragraph' && !entry.frame)
          blockIndex.set(entry.paragraph.id, index);
    }
    return blockIndex.get(id);
  };
  const raisedByAnchor = new Map<string, ReadonlySet<string>>();
  /** The pictures of a body paragraph that a negative offset lifts above it. */
  const raisedPicturesOf = (anchorId: string, index: number): ReadonlySet<string> => {
    let raised = raisedByAnchor.get(anchorId);
    if (!raised) {
      const entry = prepared[index];
      raised = new Set(
        entry?.kind === 'paragraph'
          ? anchoredDrawingAtomsInParagraph(entry.paragraph, drawingLayout!)
              .filter(({ projection }) => {
                const vertical = projection.position?.vertical;
                return (
                  vertical?.relativeFrom === 'paragraph' &&
                  vertical.align === null &&
                  (vertical.offsetEmu ?? 0) < 0
                );
              })
              .map(({ projection }) => projection.drawingNodeId)
          : []
      );
      raisedByAnchor.set(anchorId, raised);
    }
    return raised;
  };
  const hook: RaisedPictureHook = {
    reachOf(zone, tableId) {
      if (zone.sourceKind || zone.earlierSection) return undefined;
      const anchorIndex = indexOf(zone.anchorParagraphId);
      const tableIndex = indexOf(tableId);
      if (anchorIndex === undefined || tableIndex === undefined || anchorIndex <= tableIndex)
        return undefined;
      if (refusals && !refusals.allows(openPage(), zone.drawingNodeId)) return undefined;
      if (zone.pageFramedBand) return { firstRowOnly: true };
      return raisedPicturesOf(zone.anchorParagraphId, anchorIndex).has(zone.drawingNodeId)
        ? { firstRowOnly: !movesWholeTable }
        : undefined;
    },
    moved(tableId, from, to, zones) {
      const page = openPage();
      for (const zone of zones) refusals?.note(page, zone.drawingNodeId);
      // A page-framed picture stays where the page puts it, so it leaves nothing out.
      const anchorIds = zones
        .filter((zone) => !zone.pageFramedBand)
        .map((zone) => zone.anchorParagraphId);
      const moves = pageMoves.get(page) ?? [];
      // The table lays out again from its first top, or moves on from where it stands.
      const prior = moves.find((entry) => entry.tableId === tableId);
      const continues = prior !== undefined && Math.abs(prior.to - from) <= EPSILON;
      const move: RaisedPictureMove = {
        tableId,
        from: continues ? prior.from : from,
        to,
        anchorIds: [...new Set(continues ? [...prior.anchorIds, ...anchorIds] : anchorIds)],
      };
      pageMoves.set(
        page,
        prior ? moves.map((entry) => (entry === prior ? move : entry)) : [...moves, move]
      );
    },
  };
  return {
    /** The hook for the flow's tables, or undefined when no picture can reach back to one. */
    hook:
      drawingLayout && columnCount === 1 && (options.drawingExclusionPass ?? 0) >= 0
        ? hook
        : undefined,
    /** How far the tables that the pictures of `anchorId` moved carried it down its page. */
    pushOf(pageIndex: number, anchorId: string): number {
      let push = 0;
      for (const move of pageMoves.get(pageIndex) ?? [])
        if (move.anchorIds.includes(anchorId)) push += move.to - move.from;
      return push;
    },
    checkpoint: (pageIndex: number): RaisedPictureMoves | undefined => pageMoves.get(pageIndex),
    restore(pageIndex: number, moves: RaisedPictureMoves | undefined): void {
      pageMoves.clear();
      if (moves) pageMoves.set(pageIndex, [...moves]);
    },
  };
}

/** Whether two checkpoints leave the same moves out of the pictures still to come. */
export function sameRaisedPictureMoves(
  a: RaisedPictureMoves | undefined,
  b: RaisedPictureMoves | undefined
): boolean {
  if (a === b) return true;
  if (a?.length !== b?.length) return false;
  return !!a?.every((move, index) => {
    const other = b![index]!;
    return (
      move.tableId === other.tableId &&
      move.from === other.from &&
      move.to === other.to &&
      move.anchorIds.length === other.anchorIds.length &&
      move.anchorIds.every((id, at) => id === other.anchorIds[at])
    );
  });
}
