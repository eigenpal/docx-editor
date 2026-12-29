// ECMA-376 Part 1 §17.3.1.11 w:framePr (CT_FramePr) groups adjacent paragraphs
// with identical frame properties. A table whose cell paragraphs share those
// properties belongs between its neighbors. An explicit w:tblpPr (CT_TblPPr,
// §17.4.57) positions a separate table and never supplies a frame here.
import { tableTextFrame } from './framed-table-float.ts';
import { clipFrameParagraph, type PendingParagraphFrames } from './paragraph-frame-flow.ts';
import type { ParagraphFrame } from './paragraph-frame.ts';
import type { PreparedBlock } from './section-prepass-types.ts';
import type {
  BlockFragmentRecord,
  LayoutBox,
  ParagraphFragmentRecord,
} from './semantic-records.ts';
import {
  isOutOfFlowTableFragment,
  positionedTablesByAnchor,
  type PositionedTableAnchor,
} from './table-float-position.ts';
import { shiftTableFragment } from './table-fragment-finalize.ts';
import { translateBlocks } from './translate-blocks.ts';

type ShiftAnchor = (paragraphId: string, dy: number) => void;
type PositionedFrame = NonNullable<ParagraphFragmentRecord['positionedFrame']>;

type UnanchoredFrameTables = Map<string, Pick<PositionedFrame, 'sourceOrder' | 'columnIndex'>>;

/** A table or a run of consecutive paragraphs already laid out as one frame. */
interface Member {
  readonly order: number;
  readonly indices: number[];
  readonly frame: ParagraphFrame;
  readonly column: number;
  /** The block that gives a text-anchored member its place. */
  readonly anchorId: string | undefined;
  readonly box: LayoutBox;
  readonly paragraph?: PositionedFrame;
  height: number;
}

/** Drop caps and page or margin alignment place their content by other rules. */
function stacksContent(frame: ParagraphFrame): boolean {
  return !frame.dropCapLines && (frame.verticalAnchor === 'text' || !frame.yAlign);
}

function frameOf(entry: PreparedBlock | undefined): ParagraphFrame | undefined {
  const frame = entry?.kind === 'table' ? tableTextFrame(entry.table) : entry?.frame;
  return frame && stacksContent(frame) ? frame : undefined;
}

function frameMembers(
  blocks: readonly BlockFragmentRecord[],
  prepared: readonly PreparedBlock[],
  unanchored?: UnanchoredFrameTables
): Member[] {
  const members = new Map<number, Member>();
  for (const [index, block] of blocks.entries()) {
    const paragraph = block.kind === 'paragraph' ? block.positionedFrame : undefined;
    const position =
      block.kind === 'table'
        ? (block.floatingWrap ??
          (block.fragmentIndex === 0 ? unanchored?.get(block.tableId) : undefined))
        : paragraph;
    if (!position) continue;
    const order = position.sourceOrder;
    const frame = frameOf(prepared[order]);
    if (!frame) continue;
    // A text-anchored table that breaks across pages stands in the body flow,
    // and its frame paragraphs take their place from the table itself.
    if (
      frame.verticalAnchor === 'text' &&
      block.kind === 'table' &&
      (!block.floatingWrap || !isOutOfFlowTableFragment(block))
    )
      continue;
    const box = paragraph?.box ?? block.box;
    // A fixed-height frame gives each paragraph the entire clipping rectangle.
    // Only its own lines take space before a table.
    const last = block.kind === 'paragraph' && block.clipToBox ? block.lines.at(-1) : undefined;
    const content = last?.box ?? block.box;
    const height = content.y + content.height - box.y;
    const previous = members.get(order);
    if (previous) {
      previous.indices.push(index);
      previous.height = Math.max(previous.height, height);
    } else {
      members.set(order, {
        order,
        frame,
        box,
        height,
        indices: [index],
        column: position.columnIndex,
        anchorId:
          paragraph?.anchorId ??
          (block.kind === 'table' ? block.floatingWrap?.anchorId : undefined),
        ...(paragraph ? { paragraph } : {}),
      });
    }
  }
  return [...members.values()].sort((left, right) => left.order - right.order);
}

function adjacent(left: Member, right: Member): boolean {
  if (
    left.order + left.indices.length !== right.order ||
    left.frame.token !== right.frame.token ||
    left.column !== right.column
  )
    return false;
  // w:vAnchor="text" (ST_VAnchor, §17.18.100) places the frame at the next
  // paragraph outside it. The table can still move below earlier text there.
  if (left.frame.verticalAnchor === 'text') return left.anchorId === right.anchorId;
  // Page and margin anchors can skip different empty paragraphs. Their frame
  // properties and source positions determine membership on the same sheet.
  return Math.abs(left.box.y - right.box.y) < 0.001;
}

/** The page owns both sets of fragments only after it places the floating tables. */
function placeSharedFrameContent(
  blocks: BlockFragmentRecord[],
  prepared: readonly PreparedBlock[],
  shiftAnchor: ShiftAnchor = () => {},
  unanchored?: UnanchoredFrameTables
): void {
  const members = frameMembers(blocks, prepared, unanchored);
  for (let start = 0; start < members.length;) {
    const first = members[start]!;
    let end = start + 1;
    while (end < members.length && adjacent(members[end - 1]!, members[end]!)) end++;
    const group = members.slice(start, end);
    start = end;
    const paragraph = group.find((member) => member.paragraph)?.paragraph;
    const table = group.find((member) => !member.paragraph);
    if (!paragraph || !table) continue;
    // The whole frame takes the table's place, below any earlier text it clears.
    const top = first.frame.verticalAnchor === 'text' ? table.box.y : undefined;
    const height = group.reduce((total, member) => total + member.height, 0);
    const width = group.reduce((value, member) => Math.max(value, member.box.width), 0);
    const box = {
      ...paragraph.box,
      ...(top === undefined ? {} : { y: top }),
      width: first.frame.autoWidth ? width : paragraph.box.width,
      height:
        first.frame.heightRule === 'exact'
          ? paragraph.box.height
          : Math.max(height, paragraph.box.height),
    };
    const positionedFrame = { ...paragraph, box, sourceOrder: first.order };
    const indices: number[] = [];
    const ordered: BlockFragmentRecord[] = [];
    let offset = 0;
    for (const member of group) {
      const dy = top === undefined ? offset : top + offset - member.box.y;
      for (const index of member.indices) {
        indices.push(index);
        const block = blocks[index]!;
        if (block.kind === 'table') {
          ordered.push(dy ? shiftTableFragment(block, dy, shiftAnchor) : block);
        } else {
          const moved = translateBlocks([block], 0, dy)[0] as ParagraphFragmentRecord;
          if (dy) shiftAnchor(block.paragraphId, dy);
          ordered.push(
            block.clipToBox
              ? clipFrameParagraph(moved, positionedFrame)
              : { ...moved, positionedFrame }
          );
        }
      }
      offset += member.height;
    }
    // The page publishes paragraphs before floating tables. Restore the reading
    // order inside this frame without moving any other block on the page.
    indices.sort((a, b) => a - b);
    for (const [i, index] of indices.entries()) blocks[index] = ordered[i]!;
  }
}

/** A run of adjacent tables and paragraphs in one text-anchored frame. */
interface SharedTextFrame {
  readonly frame: ParagraphFrame;
  readonly tableIds: ReadonlySet<string>;
  readonly paragraphIds: ReadonlySet<string>;
}

/** Reads the runs around positioned tables only, each run once. */
function sharedTextFrames(
  positionedTables: readonly PositionedTableAnchor[],
  prepared: readonly PreparedBlock[]
): ReadonlyMap<string, SharedTextFrame> {
  const byTable = new Map<string, SharedTextFrame>();
  for (const { table, sourceIndex } of positionedTables) {
    const frame = byTable.has(table.id) ? undefined : frameOf(prepared[sourceIndex]);
    if (frame?.verticalAnchor !== 'text') continue;
    const joins = (index: number) => frameOf(prepared[index])?.token === frame.token;
    let start = sourceIndex;
    while (joins(start - 1)) start--;
    const tableIds = new Set<string>();
    const paragraphIds = new Set<string>();
    for (let index = start; joins(index); index++) {
      const entry = prepared[index]!;
      if (entry.kind === 'table') tableIds.add(entry.table.id);
      else paragraphIds.add(entry.paragraph.id);
    }
    if (paragraphIds.size === 0) continue;
    const shared = { frame, tableIds, paragraphIds };
    for (const id of tableIds) byTable.set(id, shared);
  }
  return byTable;
}

/** What the body flow gives to the frames that hold both tables and paragraphs. */
interface SharedFrameHost {
  readonly positionedTables: readonly PositionedTableAnchor[];
  readonly prepared: readonly PreparedBlock[];
  readonly pendingTables: ReadonlySet<string>;
  readonly pendingParagraphs: () => PendingParagraphFrames | undefined;
  /** Puts the waiting frame paragraphs on the page being filled, at the body cursor. */
  readonly publish: (anchorId: string) => void;
}

/**
 * Keeps the tables and paragraphs of one text-anchored frame (`w:vAnchor="text"`,
 * ST_VAnchor, §17.18.100) on one page and prices the height they take together.
 */
export function createSharedFrameFlow(host: SharedFrameHost) {
  const { positionedTables, prepared, pendingTables } = host;
  const framesTables = positionedTables.some(({ table }) => tableTextFrame(table));
  const byTable = framesTables
    ? sharedTextFrames(positionedTables, prepared)
    : new Map<string, SharedTextFrame>();
  let unanchored: UnanchoredFrameTables | undefined;
  /** The shared frames whose table and paragraphs both wait for `anchorId`. */
  const waitingFrames = (anchorId: string): readonly SharedTextFrame[] => {
    if (byTable.size === 0 || !host.pendingParagraphs()) return [];
    const result = new Set<SharedTextFrame>();
    for (const { table } of positionedTablesByAnchor(positionedTables).get(anchorId) ?? []) {
      const shared = pendingTables.has(table.id) ? byTable.get(table.id) : undefined;
      if (shared) result.add(shared);
    }
    return [...result];
  };
  return {
    /** Records a framed table with no paragraph outside the frame to anchor it. */
    noteUnanchored(
      tableId: string,
      position: Pick<PositionedFrame, 'sourceOrder' | 'columnIndex'>
    ): void {
      unanchored ??= new Map();
      unanchored.set(tableId, position);
    },
    /** Stacks the shared frames of a finished page. */
    place(blocks: BlockFragmentRecord[], shiftAnchor?: ShiftAnchor): void {
      if (framesTables || unanchored)
        placeSharedFrameContent(blocks, prepared, shiftAnchor, unanchored);
    },
    /** The page content before a table, without the paragraphs of the table's own frame. */
    outside(
      tableId: string,
      blocks: readonly BlockFragmentRecord[]
    ): readonly BlockFragmentRecord[] {
      const own = byTable.get(tableId)?.paragraphIds;
      return own
        ? blocks.filter((block) => block.kind !== 'paragraph' || !own.has(block.paragraphId))
        : blocks;
    },
    /**
     * The height that waiting content adds to a table in the same frame. `heightOf` measures
     * a table. An exact height (`w:hRule`, ST_HeightRule, §17.18.37) clips the content.
     */
    addedHeight(tableId: string, heightOf: (tableId: string) => number): number {
      const shared = byTable.get(tableId);
      if (!shared) return 0;
      const runs = new Map<string, number>();
      for (let node = host.pendingParagraphs(); node; node = node.previous) {
        const { fragment, groupId } = node.item;
        if (!shared.paragraphIds.has(fragment.paragraphId)) continue;
        const bottom = fragment.box.y + fragment.box.height;
        runs.set(groupId, Math.max(runs.get(groupId) ?? 0, bottom));
      }
      if (runs.size === 0) return 0;
      const own = heightOf(tableId);
      let height = own;
      for (const run of runs.values()) height += run;
      for (const id of shared.tableIds)
        if (id !== tableId && pendingTables.has(id)) height += heightOf(id);
      const { heightRule, height: authored = 0 } = shared.frame;
      if (heightRule === 'exact') height = Math.min(height, authored);
      else if (heightRule === 'atLeast') height = Math.max(height, authored);
      return Math.max(0, height - own);
    },
    /**
     * Whether the tables waiting for `anchorId` stay on a page that the anchor leaves. Tables on
     * their own answer `tablesStay`. A frame that also holds paragraphs stays as a whole when
     * `frameStays` finds room for it and no other frame waits. Its paragraphs are published here.
     */
    leaves(anchorId: string, tablesStay: () => boolean, frameStays = tablesStay): boolean {
      const frames = waitingFrames(anchorId);
      if (frames.length === 0) return tablesStay();
      for (let node = host.pendingParagraphs(); node; node = node.previous) {
        const { paragraphId } = node.item.fragment;
        if (!frames.some(({ paragraphIds }) => paragraphIds.has(paragraphId))) return false;
      }
      if (!frameStays()) return false;
      host.publish(anchorId);
      return true;
    },
    /** As `leaves`, when the waiting content itself pushed the anchor off the page. */
    leavesAfterPush(anchorId: string, tablesStay: () => boolean): boolean {
      if (!tablesStay()) return false;
      if (waitingFrames(anchorId).length > 0) host.publish(anchorId);
      return true;
    },
  };
}
