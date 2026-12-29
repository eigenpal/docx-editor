// The `w:keepNext` decisions of one layout pass (CT_OnOff, ECMA-376 Part 1 §17.3.1.15).
//
// `pagination-keeps.ts` holds the rule as pure functions of one lookahead. This module binds
// that lookahead to the blocks of a pass, so that the story loop asks by block index, and
// caches range summaries of each chain for one measurement context.

import type { OoxmlNode } from '@docx-editor.dev/core/store';
import { anchorsSpacingDependentBand } from './drawing-placement-exclusion.ts';
import { anchoredDrawingAtomsInParagraph } from './drawing-atom-walk.ts';
import type { InlineDrawingLayoutContext } from './drawing-layout.ts';
import { wrapsText } from './anchor-content-top.ts';
import { readTableFloatPosition } from './table-float-properties.ts';
import { tablePropertiesOf } from './cell-float-tables.ts';
import { createKeepRangeIndex, type KeepRange } from './pagination-keep-index.ts';
import {
  fitExtent,
  followingKeepOpening,
  keepNextGroupNeed,
  keepNextTailLines,
  shortestOpeningLines,
  type KeepNextLine,
  type KeepNextPlacement,
  type KeepNextSource,
} from './pagination-keeps.ts';

/** A pass's `w:keepNext` decisions, bound to its blocks and its layout mode. */
export interface KeepNextChains {
  /** {@link keepNextGroupNeed} for the chain head at `start`. */
  need(
    start: number,
    carry: number,
    at: Omit<KeepNextPlacement, 'compatibilityMode' | 'closingSpaceAfter'>
  ): number | null;
  /**
   * Line index the paragraph at `start` breaks before when it splits early
   * ({@link keepNextTailLines}), or `lineCount` when it does not. `cursorY` is where its
   * first line goes, after its space before.
   */
  tailBreak(start: number, lineCount: number, cursorY: number, contentHeight: number): number;
  /**
   * {@link tailBreak} for the part of the paragraph that continues on a new page or column.
   * `lines` are the lines of the paragraph as placement holds them, the part starts at
   * `lines[from]`, and `cursorY` is where that line goes. The answer indexes `lines`.
   */
  tailFrom(
    start: number,
    lines: readonly KeepNextLine[],
    from: number,
    cursorY: number,
    contentHeight: number
  ): number;
  /** `floor`, or the reserve of {@link need} when that is larger. */
  reserve(
    floor: number,
    start: number,
    carry: number,
    at: Parameters<KeepNextChains['need']>[2]
  ): number;
  /**
   * {@link followingKeepOpening} of the block at `start`, with `room` left beside it. It is
   * priced above this page's note area, or on a `fresh` page, which cites no footnote yet.
   */
  opening(start: number, room: number, fresh?: boolean): number | null | undefined;
}

/**
 * Build lazy summaries only within consecutive paragraph chains. `end[at]` is the last block
 * of the chain through `at`. Exported for tests: a plan over the summaries equals a plan over
 * the members one by one.
 */
export function indexedKeepSource(source: KeepNextSource, end: readonly number[]): KeepNextSource {
  const empty: KeepRange = {
    before: 0,
    after: 0,
    advance: 0,
    maxWhole: -Infinity,
    maxSplit: -Infinity,
    last: -1,
    lastSplit: -1,
  };
  const rangeIndex = createKeepRangeIndex(
    source.blocks.length,
    (at) => {
      if (source.dynamicBlock?.(at)) return null;
      if (source.skipBlock?.(at)) return empty;
      const block = source.blocks[at]!;
      if (
        block.kind !== 'paragraph' ||
        !block.keeps?.keepNext ||
        !block.spacing ||
        source.breaksBefore?.(at) ||
        at + 1 === source.blocks.length
      )
        return null;
      const lines = source.linesFor(at);
      if (lines.some((line) => line.pageBreakAfter || line.columnBreakAfter)) return null;
      const whole = fitExtent(lines, lines.length);
      const advance = lines.reduce((sum, line) => sum + line.height, 0) + block.spacing.after;
      const splits = shortestOpeningLines(lines.length, lines.length, block.keeps) < lines.length;
      return {
        before: block.spacing.before,
        after: block.spacing.after,
        advance,
        maxWhole: whole,
        maxSplit: splits ? whole : -Infinity,
        last: at,
        lastSplit: splits ? at : -1,
      };
    },
    source.sumAdjacentSpacing === true
  );
  return { ...source, rangeIndex, chainEnd: (start) => end[start]! };
}

/**
 * The drawing questions of the lookahead: {@link KeepNextLookahead.dynamicBlock},
 * {@link KeepNextLookahead.outOfFlow}, and {@link KeepNextLookahead.anchorsFloat}.
 */
function withDrawings(
  source: KeepNextSource,
  drawings: InlineDrawingLayoutContext | undefined
): KeepNextSource {
  const { blocks } = source;
  const paragraph = (at: number) =>
    blocks[at]?.kind === 'paragraph' ? blocks[at]!.paragraph : undefined;
  const anchors = new WeakMap<OoxmlNode, boolean>();
  const anchorsFloat = (at: number) => {
    const node = paragraph(at);
    if (!node || !drawings) return false;
    let value = anchors.get(node);
    if (value === undefined) {
      const atoms = anchoredDrawingAtomsInParagraph(node, drawings);
      value = atoms.some((atom) => wrapsText(atom.projection.wrap));
      anchors.set(node, value);
    }
    return value;
  };
  return {
    ...source,
    dynamicBlock: drawings
      ? (at) => {
          const node = paragraph(at);
          return node?.kind === 'paragraph' && anchorsSpacingDependentBand(node, drawings);
        }
      : source.dynamicBlock,
    outOfFlow: (at) => {
      const block = blocks[at];
      if (block?.kind === 'paragraph') return !!block.frame;
      return !!block?.table && !!readTableFloatPosition(tablePropertiesOf(block.table));
    },
    anchorsFloat,
  };
}

/**
 * Bind the keep-next lookahead of one layout pass. `drawings` answers the questions about
 * drawings, frames, and floating tables (`withDrawings`).
 */
export function keepNextChains(
  pass: KeepNextSource & { readonly drawings?: InlineDrawingLayoutContext },
  compatibilityMode: number | undefined
): KeepNextChains {
  const source = withDrawings(pass, pass.drawings);
  const end: number[] = new Array(source.blocks.length);
  for (let at = source.blocks.length - 1; at >= 0; at -= 1) {
    const block = source.blocks[at]!;
    end[at] =
      at + 1 < end.length &&
      (source.skipBlock?.(at) || (block.kind === 'paragraph' && block.keeps?.keepNext))
        ? end[at + 1]!
        : at;
  }
  let context: string | undefined;
  let indexed: KeepNextSource;
  const current = () => {
    const key = source.contextKey?.() ?? '';
    if (!indexed || key !== context) {
      context = key;
      indexed = indexedKeepSource(source, end);
    }
    return indexed;
  };
  const need: KeepNextChains['need'] = (start, carry, at) =>
    keepNextGroupNeed(
      { ...current(), start, carry },
      { ...at, compatibilityMode, closingSpaceAfter: source.noteClosing?.() }
    );
  /** `part` replaces the lookahead's lines of the paragraph: the lines a new page still holds. */
  const tail = (
    start: number,
    room: number,
    pageHeight: number,
    part?: readonly KeepNextLine[]
  ) => {
    if (!source.blocks[start]?.keeps?.keepNext || source.skipBlock?.(start)) return 0;
    const indexed = current();
    const linesFor = part
      ? (at: number) => (at === start ? part : indexed.linesFor(at))
      : indexed.linesFor;
    const closingSpaceAfter = source.noteClosing?.();
    const look = { ...indexed, linesFor, start, carry: 0, headLead: 0, closingSpaceAfter };
    return keepNextTailLines(look, room, pageHeight, compatibilityMode);
  };
  return {
    need,
    reserve: (floor, start, carry, at) => Math.max(floor, need(start, carry, at) ?? 0),
    tailBreak: (start, lineCount, cursorY, contentHeight) =>
      lineCount - tail(start, contentHeight - cursorY, contentHeight),
    tailFrom: (start, lines, from, cursorY, contentHeight) =>
      lines.length - tail(start, contentHeight - cursorY, contentHeight, lines.slice(from)),
    // `start` follows the table. When a kept paragraph leads into the table, the chain
    // head already priced the chain, so the table prices only the next block's opening.
    opening: (start, room, fresh) =>
      followingKeepOpening(
        { ...current(), closingSpaceAfter: fresh ? undefined : source.noteClosing?.() },
        start,
        room,
        !source.blocks[start - 2]?.keeps?.keepNext
      ),
  };
}
