// Spacing between words for a drag of whole words inside one paragraph.
//
// A selection of whole words has no space at its edges, so a move of the bare words leaves two
// spaces at the source and no space at the drop point. This file keeps one space at each place.
// The rules read only the text of one paragraph (`w:p`, CT_P, ECMA-376 Part 1 §17.3.1.22),
// which is the text of its runs (`w:t`, CT_Text, §17.3.3.31):
//
// - The rules apply only when the selection starts and ends with a letter or a digit and the
//   characters beside it are not letters or digits. A selection that holds its own spaces, or
//   part of a word, moves exactly as selected.
// - The removal takes one U+0020 space beside the words: the space after them, or the space
//   before them when punctuation or the paragraph end follows. A tab (`w:tab`, CT_Empty,
//   §17.3.3.32) or a second space stays, because it is deliberate.
// - The landing adds one U+0020 space on a side where a letter, a digit, or closing punctuation
//   meets the words. A drop inside a word adds no space.

import type { SemanticPosition } from '@docx-editor.dev/core/layout';
import type { TreeDocOp } from '@docx-editor.dev/core/store';
import { isWordCharacterAt } from '../layout/semantic-word-navigation.ts';

/** Punctuation that ends a phrase, which takes no space before it. */
const CLOSING = /[.,;:!?)\]}\u2019\u201D\u2026%]/u;

const OPENING = /[\p{Ps}\p{Pi}]/u;

/** The removal range of a move of `text.slice(from, to)`, with one beside space when it applies. */
export interface SpacedRange {
  readonly from: number;
  readonly to: number;
}

/**
 * Whether `text.slice(from, to)` is whole words: a letter or digit at each edge, and no letter
 * or digit beside it.
 */
export function holdsWholeWords(text: string, from: number, to: number): boolean {
  if (to <= from) return false;
  if (!isWordCharacterAt(text, from) || !isWordCharacterAt(text, to - 1)) return false;
  return !isWordCharacterAt(text, from - 1) && !isWordCharacterAt(text, to);
}

/**
 * The range a move removes for the whole words at `from`..`to`: the words and one U+0020 space
 * beside them, so one space stays between the neighbors. The space after the words goes first;
 * the space before them goes when punctuation or the paragraph end follows.
 */
export function spacedRemoval(text: string, from: number, to: number): SpacedRange {
  const before = text[from - 1];
  const after = text[to];
  const separated = before === undefined || !CLOSING.test(before);
  if (after === ' ' && separated) return { from, to: to + 1 };
  if (before === ' ' && (after === undefined || CLOSING.test(after))) return { from: from - 1, to };
  return { from, to };
}

/** The spaces a landing of whole words at `offset` of `text` adds before and after them. */
export function landingSpaces(
  text: string,
  offset: number
): { readonly before: boolean; readonly after: boolean } {
  const left = offset > 0 ? text[offset - 1] : undefined;
  const right = text[offset];
  const leftWord = isWordCharacterAt(text, offset - 1);
  const rightWord = isWordCharacterAt(text, offset);
  if (leftWord && rightWord) return { before: false, after: false };
  return {
    before: left !== undefined && (leftWord || CLOSING.test(left)),
    after:
      rightWord ||
      ((left === undefined || left === ' ') && right !== undefined && OPENING.test(right)),
  };
}

/**
 * The ops that put spaces beside whole words landing at `at` of the paragraph text `text`, and
 * the point the words then land at. No ops for a plan that is not whole words.
 */
export function spacedLanding(
  spaced: boolean,
  at: SemanticPosition,
  text: string | null
): { readonly ops: TreeDocOp[]; readonly at: SemanticPosition } {
  if (!spaced || text === null) return { ops: [], at };
  const { before, after } = landingSpaces(text, at.offset);
  const space = (offset: number): TreeDocOp => ({
    op: 'insertText',
    paragraphId: at.paragraphId,
    offset,
    text: ' ',
  });
  // The space after goes in first, so the fragment lands before it.
  const ops = [...(after ? [space(at.offset)] : []), ...(before ? [space(at.offset)] : [])];
  return { ops, at: before ? { ...at, offset: at.offset + 1 } : at };
}
