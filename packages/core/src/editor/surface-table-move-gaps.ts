// Where a whole table can go when it moves, by key or by drag.
//
// A table (`w:tbl`, `CT_Tbl`, ECMA-376 Part 1 §17.4.37) moves among the paragraphs and tables of
// its story container, in reading order. Block-level content controls (`w:sdt`, §17.5.2.29) and
// block-level custom XML (`w:customXml`, `CT_CustomXmlBlock`, §17.5.1.6) are transparent: their
// paragraphs count one by one, so a step can stop between two paragraphs of a control. A gap at
// the edge of a wrapper is outside it, so a step leaves a control at its edge. Content that a
// lock (`w:lock`, §17.5.2.23, `ST_Lock` §17.18.49) or a data binding guards takes no table in,
// and a key step that would cross it is refused.

import type { OoxmlNode, OoxmlPart } from '../store/package/ooxml-tree.ts';
import {
  blockStoryContainerChildren,
  MAX_STORY_SDT_NESTING,
} from '../store/package/story-blocks.ts';
import { isBlockWrapper, storyContainerOf } from '../store/store/tree-op-move-table.ts';
import { effectiveContentLockAt, isBoundAt, parentOf } from '../store/store/tree-op-nodes.ts';

/** One paragraph or table of the story, other than the table that moves. */
export interface TableMoveLeaf {
  readonly id: string;
  /** The block the table moves before to land just above this leaf. */
  readonly beforeBlockId: string;
  /** Whether a lock or a binding guards this leaf, so a table cannot pass or join it. */
  readonly guarded: boolean;
  /** Whether a lock or a binding guards the place above this leaf. */
  readonly landingGuarded: boolean;
}

export interface TableMoveGaps {
  /** The paragraphs and tables of the story in reading order, without the moving table. */
  readonly leaves: readonly TableMoveLeaf[];
  /** How many leaves come before the table: it sits above `leaves[current]`. */
  readonly current: number;
}

interface Walked {
  readonly id: string;
  /** The wrappers around the leaf, outermost first. */
  readonly wrappers: readonly string[];
}

const guardedAt = (part: OoxmlPart, id: string): boolean =>
  isBoundAt(part, id) || effectiveContentLockAt(part, id).content;

/** The leaves of the story that holds `tableId`, or null when the table is not in one. */
export function tableMoveGaps(part: OoxmlPart, tableId: string): TableMoveGaps | null {
  const parent = parentOf(part, tableId);
  const container = parent ? storyContainerOf(part, parent) : null;
  if (!container || container.kind === 'textValue') return null;
  const walked: Walked[] = [];
  let current = -1;
  const walk = (children: readonly OoxmlNode[], wrappers: readonly string[]): void => {
    for (const child of children) {
      if (child.kind === 'textValue') continue;
      if (child.id === tableId) current = walked.length;
      else if (child.kind === 'paragraph' || child.kind === 'table') {
        walked.push({ id: child.id, wrappers });
      } else if (isBlockWrapper(child) && wrappers.length < MAX_STORY_SDT_NESTING) {
        walk(blockStoryContainerChildren(child) ?? [], [...wrappers, child.id]);
      }
    }
  };
  walk(container.children, []);
  if (current === -1) return null;
  const leaves = walked.map((leaf, index): TableMoveLeaf => {
    // Climb out of each wrapper that this leaf opens: the gap above it is outside the wrapper.
    const previous = new Set(walked[index - 1]?.wrappers ?? []);
    let beforeBlockId = leaf.id;
    for (let at = leaf.wrappers.length - 1; at >= 0; at -= 1) {
      const wrapper = leaf.wrappers[at]!;
      if (previous.has(wrapper)) break;
      beforeBlockId = wrapper;
    }
    const landing = parentOf(part, beforeBlockId);
    return {
      id: leaf.id,
      beforeBlockId,
      guarded: guardedAt(part, leaf.id),
      landingGuarded: landing ? guardedAt(part, landing.id) : true,
    };
  });
  return { leaves, current };
}

/** Why a key step is refused when it would cross guarded content. */
export const TABLE_MOVE_LOCKED_REFUSAL = 'this content is locked';

/**
 * The block that `tableId` moves before for one key step, past one paragraph or table. Null at
 * the edge of its story; `locked` when the step would pass a guarded paragraph or table.
 */
export function tableStepTarget(
  part: OoxmlPart,
  tableId: string,
  direction: 'up' | 'down'
): string | 'locked' | null {
  const gaps = tableMoveGaps(part, tableId);
  if (!gaps) return null;
  const crossed = gaps.leaves[direction === 'up' ? gaps.current - 1 : gaps.current];
  // The story keeps a paragraph after its last table, so the last gap is not a stop.
  const landing = gaps.leaves[direction === 'up' ? gaps.current - 1 : gaps.current + 1];
  if (!crossed || !landing) return null;
  if (crossed.guarded || landing.landingGuarded) return 'locked';
  return landing.beforeBlockId;
}
