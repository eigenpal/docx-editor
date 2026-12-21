// A story's list walk read in parts, one run of blocks at a time.

import type { OoxmlElement } from '../store/package/ooxml-tree.ts';
import type { ListNumContinuation } from './list-resolve-listnum.ts';
import { resolveListSequenceSteps, type ResolvedListItem } from './list-resolve.ts';
import type { NumberingIndex } from './numbering-index.ts';
import type { StyleCascadeTable } from './style-cascade.ts';
import { walkStoryParagraphs } from './story-paragraph-walk.ts';

/** The items of one part of a story's list walk, and where the walk stands after it. */
export interface ContinuedListItems {
  readonly items: ReadonlyMap<string, ResolvedListItem>;
  readonly continuation: Readonly<ListNumContinuation> | undefined;
}

/**
 * `storyListItemSteps` over `blocks`, the blocks of a story that follow the paragraphs whose
 * walk left `seed`. Each `w:numPr` (`CT_NumPr`, ECMA-376 Part 1 §17.3.1.19) counts on the
 * counters of its `w:numId` (`CT_DecimalNumber`, §17.9.18), which every paragraph before it
 * moved. So the items of the parts, read in order with each part's counters, are the items of
 * one walk over the whole story. `seed` must come from a walk over the same `index` and
 * `styleCascade`.
 */
export function* continuedStoryListItemSteps(
  blocks: readonly OoxmlElement[],
  index: NumberingIndex,
  styleCascade: StyleCascadeTable | undefined,
  isFontAvailable: ((family: string) => boolean) | undefined,
  seed: Readonly<ListNumContinuation> | undefined
): Generator<void, ContinuedListItems> {
  // As `storyListItemSteps`: without a `w:num` (`CT_Num`, §17.9.15), no paragraph is numbered.
  if (index.nums.size === 0) return { items: new Map(), continuation: seed };
  const paragraphs = walkStoryParagraphs(blocks, 8, true);
  if (paragraphs.length === 0) return { items: new Map(), continuation: seed };
  // Keep the earlier prefix unchanged if this walk stops before it finishes.
  const continuation = { ...seed };
  const resolve = yield* resolveListSequenceSteps(
    paragraphs,
    index,
    styleCascade,
    isFontAvailable,
    undefined,
    undefined,
    continuation
  );
  return { items: resolve.items, continuation };
}
