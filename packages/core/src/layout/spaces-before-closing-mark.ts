// Spaces between East Asian text and a full-width closing mark, as in `天地    ，`.
//
// `w:kinsoku` (CT_OnOff, ECMA-376 Part 1, 17.3.1.16) keeps the mark off a line start, so the
// character, its spaces, and the mark are one group. These U+0020 characters (`w:t`, CT_Text,
// 17.3.3.31) are inside the group. They take room on the line, and the mark hangs
// (`w:overflowPunct`, CT_OnOff, 17.3.1.21) only after spaces that fit. When the group needs
// punctuation compression, the mark first tries to stay inside the margin
// (`finalMarkPlacements`). Before ordinary text, the same spaces end the line and hang.

import { isIdeographicForLineBreak } from './cjk-line-break.ts';
import type { CjkParagraphBreaks } from './cjk-paragraph-breaks.ts';
import type { FieldAwarePiece } from './field-pieces.ts';
import { EAST_ASIAN, HANGUL, INLINE_SPACE, PUNCTUATION } from './line-break-class.ts';
import { OVERFLOW_TOLERANCE_PT } from './paragraph-alignment-tolerance.ts';

/**
 * How spaces before a full-width closing mark meet the line end. `held` spaces belong to the
 * group that kinsoku keeps together. With kinsoku off, `loose` spaces may end the line and the
 * mark may open the next one. In both cases a mark does not hang after spaces that were cut off.
 */
export type SpacesBeforeMark = 'held' | 'loose';

const CLOSING_MARK = /^[\p{Pe}\p{Pf}\p{Po}]$/u;

const isFullWidthClosingMark = (cluster: string): boolean => {
  const unit = cluster.charCodeAt(0);
  // The half-width forms U+FF61 to U+FF9F are not full-width marks.
  return (
    cluster.length === 1 &&
    isIdeographicForLineBreak(unit) &&
    !(unit >= 0xff61 && unit <= 0xff9f) &&
    CLOSING_MARK.test(cluster)
  );
};

/**
 * The offsets after each such space, up to the mark, or undefined when the text has none.
 * Punctuation before the spaces keeps its own compression rules, and Korean text keeps its
 * word rules. One forward pass.
 */
export function spacesBeforeClosingMarks(
  clusters: readonly { readonly text: string; readonly utf16From: number }[],
  classes: readonly number[],
  opensAt: (offset: number) => boolean,
  koreanAt: (offset: number) => boolean
): ReadonlyMap<number, SpacesBeforeMark> | undefined {
  let found: Map<number, SpacesBeforeMark> | undefined;
  for (let index = 1; index < clusters.length; index++) {
    if (clusters[index]!.text !== ' ') continue;
    const first = index;
    while (clusters[index]?.text === ' ') index++;
    const mark = clusters[index];
    if (!mark) break;
    const before = classes[first - 1]!;
    if ((before & EAST_ASIAN) === 0 || (before & (HANGUL | INLINE_SPACE | PUNCTUATION)) !== 0)
      continue;
    if (!isFullWidthClosingMark(mark.text) || koreanAt(mark.utf16From)) continue;
    const kind = opensAt(clusters[first]!.utf16From) ? 'loose' : 'held';
    found ??= new Map();
    for (let space = first + 1; space <= index; space++)
      found.set(clusters[space]!.utf16From, kind);
  }
  return found;
}

interface GroupCandidate {
  readonly pieceIndex: number;
  readonly text: string;
  /** Model offsets of `text`. */
  readonly range: { readonly start: number; readonly end: number };
}

/**
 * The candidate that continues the group whose last candidate, `text`, ends at model offset
 * `end` in `pieces[pieceIndex]`: the next run's first candidate, or the rest of this run where
 * spaces lead to a closing mark.
 */
export function groupCandidateAfter(
  breaks: CjkParagraphBreaks,
  pieces: readonly FieldAwarePiece[],
  pieceIndex: number,
  end: number,
  text: string
): GroupCandidate | undefined {
  const candidate = (index: number, from: number, to: number): GroupCandidate => {
    const { start, text: source } = pieces[index]!;
    return {
      pieceIndex: index,
      text: source.slice(from, to),
      range: { start: start + from, end: start + to },
    };
  };
  const piece = pieces[pieceIndex]!;
  if (end < piece.end) {
    const boundary = end - piece.start;
    if (breaks.spacesBeforeMark(piece, boundary) !== 'held') return undefined;
    // The first cut after `boundary`, by binary search: a run can hold many groups.
    const cuts = breaks.boundaries(piece);
    let low = 0;
    let high = cuts.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (cuts[mid]! > boundary) high = mid;
      else low = mid + 1;
    }
    return low < cuts.length ? candidate(pieceIndex, boundary, cuts[low]!) : undefined;
  }
  const next = pieces[pieceIndex + 1];
  if (!next || breaks.decision(next, 0, text, next.text) === 'opens') return undefined;
  return candidate(pieceIndex + 1, 0, breaks.boundaries(next)[0] ?? next.text.length);
}

/**
 * The placements to try, in order, for the final mark of a group that fits a line only when the
 * line's punctuation compresses (`w:characterSpacingControl`, CT_CharacterSpacing, 17.15.1.18).
 * The group ends at model offset `end` in `piece`. After held spaces, the mark first gives its
 * blank half and stays inside the margin. Any other mark that may hang hangs.
 */
export function finalMarkPlacements(
  breaks: Pick<CjkParagraphBreaks, 'spacesBeforeMark'>,
  piece: FieldAwarePiece,
  end: number,
  hangAdvance: number | undefined
): readonly { readonly hangAdvance?: number }[] {
  if (hangAdvance === undefined) return [{}];
  const afterSpaces = breaks.spacesBeforeMark(piece, end - 1 - piece.start) === 'held';
  return afterSpaces ? [{}, { hangAdvance }] : [{ hangAdvance }];
}

/**
 * Line placement's view of these spaces, shared with the anchor-line probe. `Line` identifies
 * a line: a mark does not hang on the line where the spaces before it were cut off.
 */
export function closingMarkSpaces<Line>(
  breaks: Pick<CjkParagraphBreaks, 'spacesBeforeMark'> | null | undefined
) {
  let clipped: Line | undefined;
  return {
    /** Whether the candidate that ends at `boundary` keeps its spaces for the mark after them. */
    held: (piece: FieldAwarePiece, boundary: number): boolean =>
      breaks?.spacesBeforeMark(piece, boundary) === 'held',
    clippedOn: (line: Line): boolean => clipped === line,
    /** Record a placed candidate: `text` took `width` on `line`. */
    placed(
      line: Line,
      piece: FieldAwarePiece,
      boundary: number,
      text: string,
      width: number,
      measure: (text: string) => number
    ): void {
      clipped =
        breaks?.spacesBeforeMark(piece, boundary) !== undefined &&
        width < measure(text) - OVERFLOW_TOLERANCE_PT
          ? line
          : undefined;
    },
  };
}
