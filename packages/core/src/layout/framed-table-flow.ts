// ECMA-376 Part 1 §17.3.1.11 w:framePr (CT_FramePr) groups adjacent paragraphs
// with identical frame properties. A table whose cell paragraphs share those
// properties belongs between its neighbors. An explicit w:tblpPr (CT_TblPPr,
// §17.4.57) positions a separate table and never supplies a frame here.
import { tableTextFrame } from './framed-table-float.ts';
import { clipFrameParagraph } from './paragraph-frame-flow.ts';
import type { ParagraphFrame } from './paragraph-frame.ts';
import type { PreparedBlock } from './section-prepass-types.ts';
import type {
  BlockFragmentRecord,
  LayoutBox,
  ParagraphFragmentRecord,
} from './semantic-records.ts';
import { shiftTableFragment } from './table-fragment-finalize.ts';
import { translateBlocks } from './translate-blocks.ts';

type ShiftAnchor = (paragraphId: string, dy: number) => void;
type PositionedFrame = NonNullable<ParagraphFragmentRecord['positionedFrame']>;

export type UnanchoredFrameTables = Map<
  string,
  Pick<PositionedFrame, 'sourceOrder' | 'columnIndex'>
>;

/** A table or a run of consecutive paragraphs already laid out as one frame. */
interface Member {
  readonly order: number;
  readonly indices: number[];
  readonly frame: ParagraphFrame;
  readonly column: number;
  readonly box: LayoutBox;
  readonly paragraph?: PositionedFrame;
  height: number;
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
    const entry = prepared[order];
    const frame = entry?.kind === 'table' ? tableTextFrame(entry.table) : entry?.frame;
    if (!frame || frame.dropCapLines || frame.yAlign || frame.verticalAnchor === 'text') continue;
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
        ...(paragraph ? { paragraph } : {}),
      });
    }
  }
  return [...members.values()].sort((left, right) => left.order - right.order);
}

function adjacent(left: Member, right: Member): boolean {
  // Page and margin anchors can skip different empty paragraphs. Their frame
  // properties and source positions determine membership on the same sheet.
  return (
    left.order + left.indices.length === right.order &&
    left.frame.token === right.frame.token &&
    left.column === right.column &&
    Math.abs(left.box.y - right.box.y) < 0.001
  );
}

/** The page owns both sets of fragments only after it places the floating tables. */
export function placeSharedFrameContent(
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
    if (!paragraph || !group.some((member) => !member.paragraph)) continue;
    const height = group.reduce((total, member) => total + member.height, 0);
    const width = group.reduce((value, member) => Math.max(value, member.box.width), 0);
    const box = {
      ...paragraph.box,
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
      for (const index of member.indices) {
        indices.push(index);
        const block = blocks[index]!;
        if (block.kind === 'table') {
          ordered.push(offset ? shiftTableFragment(block, offset, shiftAnchor) : block);
        } else {
          const moved = translateBlocks([block], 0, offset)[0] as ParagraphFragmentRecord;
          if (offset) shiftAnchor(block.paragraphId, offset);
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
