// Alignment of a line that breaks at the character level: `w:wordWrap` is off (`CT_OnOff`,
// ECMA-376 §17.3.1.45) and the paragraph mark is not Korean (`breaksAtCharacters`). The spaces
// that end such a line are content, not white space that hangs past the margin. By the
// paragraph's `w:jc` (`CT_Jc`, §17.3.1.13; `ST_Jc`, §17.18.44), a right or centered line
// counts them, and a distributed line, or a justified one under East Asian defaults
// (`spreadsCharacterGaps`), spreads its slack over every character, the end spaces included.
import { PAGE_BREAK_CHAR } from '@docx-editor.dev/core/store';
import { automaticTextSpacingBefore } from './cjk-automatic-spacing.ts';
import {
  characterPieces,
  opensGap as opensDistributedGap,
  spaceSlackCapacity,
  type CharacterPiece,
} from './distributed-character-spacing.ts';
import type { DistributedSpacing } from './distributed-spacing.ts';
import { fitTextGroupOf } from './fit-text-groups.ts';
import { isLineEndSpaceSpan } from './line-end-whitespace.ts';
import { SLACK_RESIDUE_PT } from './paragraph-alignment-tolerance.ts';
import type { PendingLine } from './pending-line.ts';
import type { StyleSpanRecord, TextMeasurer } from './semantic-records.ts';

/**
 * A right or centered line: the whole line, its end spaces too, moves by the slack. `used` is
 * the line's content extent from `indentLeft`; without it (a right-to-left justified last line
 * set flush right), the spans' own extent stands in.
 */
export function alignCharacterBreakLine(
  spans: readonly StyleSpanRecord[],
  alignment: 'center' | 'right',
  indentLeft: number,
  available: number,
  used: number | undefined
): readonly StyleSpanRecord[] {
  const extent =
    used ??
    spans.reduce((end, span) => Math.max(end, span.box.x + span.box.width), -Infinity) - indentLeft;
  const slack = available - extent;
  if (slack <= SLACK_RESIDUE_PT) return spans;
  const offset = alignment === 'center' ? slack / 2 : slack;
  return spans.map((span) => ({ ...span, box: { ...span.box, x: span.box.x + offset } }));
}

/**
 * Whether the spaces that end `line` are content for alignment: the line breaks at characters
 * (`PendingLine.spacesAreContent`). A justified line that is not set as a last line, is not
 * distributed, and does not spread its character gaps (`spreadsCharacterGaps`) hangs its end
 * spaces as under word wrapping.
 */
export function lineSpacesAreContent(
  line: Pick<PendingLine, 'spacesAreContent' | 'spreadsCharacterGaps'> | undefined,
  alignment: string,
  isLastLine: boolean,
  distributed: DistributedSpacing | undefined
): boolean {
  if (line?.spacesAreContent !== true) return false;
  return (
    alignment !== 'both' ||
    isLastLine ||
    distributed !== undefined ||
    line.spreadsCharacterGaps === true
  );
}

const isClosingBreak = (span: StyleSpanRecord): boolean =>
  span.box.width === 0 && (span.text === '\n' || span.text === PAGE_BREAK_CHAR);

const isSpacePiece = (piece: StyleSpanRecord): boolean => /^ +$/u.test(piece.text);

/**
 * Whether a gap opens between two adjacent pieces: where a distributed line opens one
 * ({@link opensDistributedGap}: never inside a fitted group or between the letters of a kerned
 * run), and never between two right-to-left letters, which a joined script keeps together.
 */
function opensGap(before: CharacterPiece, after: CharacterPiece): boolean {
  if (!opensDistributedGap(before, after)) return false;
  const rtl = (piece: StyleSpanRecord) => piece.style.shaping?.direction === 'rtl';
  return !(
    rtl(before.span) &&
    rtl(after.span) &&
    !isSpacePiece(before.span) &&
    !isSpacePiece(after.span)
  );
}

/**
 * A justified or distributed line that ends in spaces and is not set as a last line. Every
 * character is a break opportunity, so every gap between two characters is a slot, the end
 * spaces included. As on a distributed line, each U+0020 that is not the last character first
 * takes a bounded share of its own advance (`spaceSlackCapacity`), and the rest of the slack
 * goes in equal steps to the slots. Returns null when the line does not end in spaces, holds
 * only spaces, has no slack, or holds a tab or a float passage, whose positions are fixed.
 */
export function spreadLineWithEndSpaces(
  spans: readonly StyleSpanRecord[],
  measurer: TextMeasurer,
  indentLeft: number,
  available: number,
  distributed: DistributedSpacing | undefined
): readonly StyleSpanRecord[] | null {
  let end = spans.length;
  while (end > 0 && isClosingBreak(spans[end - 1]!)) end -= 1;
  let contentEnd = end;
  while (contentEnd > 0 && isLineEndSpaceSpan(spans[contentEnd - 1]!)) contentEnd -= 1;
  if (contentEnd === end || contentEnd === 0) return null;
  if (spans.some((span) => span.text.includes('\t') || (span.wrapAdvanceBefore ?? 0) > 0))
    return null;
  const last = spans[end - 1]!;
  const slack = available - (last.box.x + last.box.width - indentLeft);
  if (slack <= SLACK_RESIDUE_PT) return null;
  // Every character of such a line is a break opportunity, so a line in `'spaces'` spacing
  // spreads by the `'characters'` share too.
  const spacing =
    distributed === undefined || distributed === 'spaces' ? 'characters' : distributed;
  const characters: CharacterPiece[] = [
    ...characterPieces(spans.slice(0, end), measurer, spacing),
    ...spans.slice(end).map((span) => ({ span, held: false })),
  ];
  const pieces = characters.map((character) => character.span);
  const visible = pieces.flatMap((piece, index) => (piece.box.width > 1e-6 ? [index] : []));
  // The pieces after which a gap opens, and the slack each space and automatic gap takes first.
  const slots = new Set<number>();
  const capacities = new Map<number, number>();
  const gapCapacities = new Map<number, number>();
  let totalCapacity = 0;
  // A gap before a space widens the space, so a letter keeps its own advance in either
  // direction; bidi gives the gap after a span to that span.
  const widened = new Set<number>();
  for (let at = 0; at < visible.length - 1; at++) {
    const piece = pieces[visible[at]!]!;
    const next = pieces[visible[at + 1]!]!;
    if (opensGap(characters[visible[at]!]!, characters[visible[at + 1]!]!)) {
      if (!isSpacePiece(piece) && isSpacePiece(next) && fitTextGroupOf(next) === undefined)
        widened.add(visible[at + 1]!);
      else slots.add(visible[at]!);
    }
    // An automatic gap between East Asian and other text grows up to twice its size.
    const automatic = automaticTextSpacingBefore(next);
    if (automatic > 0) {
      gapCapacities.set(visible[at + 1]!, automatic);
      totalCapacity += automatic;
    }
    if (!isSpacePiece(piece) || fitTextGroupOf(piece) !== undefined) continue;
    const capacity = spaceSlackCapacity(piece, piece.box.width, measurer, spacing);
    capacities.set(visible[at]!, capacity);
    totalCapacity += capacity;
  }
  const gaps = slots.size + widened.size;
  if (gaps === 0 && totalCapacity <= 0) return null;
  // As in `distributeLineCharacters`: the spaces and automatic gaps fill first, in proportion to
  // their capacity, and a negative total returns the excess width of balanced spaces.
  const filled = totalCapacity > 0 ? Math.min(1, slack / totalCapacity) : 1;
  const step = gaps > 0 ? (slack - filled * totalCapacity) / gaps : 0;
  let shift = 0;
  return pieces.map((piece, index) => {
    shift += filled * (gapCapacities.get(index) ?? 0);
    const grow = widened.has(index) ? step : 0;
    const placed =
      shift === 0 && grow === 0
        ? piece
        : {
            ...piece,
            box: { ...piece.box, x: piece.box.x + shift, width: piece.box.width + grow },
          };
    shift += grow + (slots.has(index) ? step : 0) + filled * (capacities.get(index) ?? 0);
    return placed;
  });
}

/**
 * A justified or distributed line that `spreadLineWithEndSpaces` does not spread: `justify`
 * sets the text before the end spaces inside the measure those spaces leave, and the spaces
 * follow it at their own width. A line that holds only spaces is not spread.
 */
export function justifyBeforeEndSpaces(
  spans: readonly StyleSpanRecord[],
  available: number,
  justify: (content: readonly StyleSpanRecord[], measure: number) => readonly StyleSpanRecord[]
): readonly StyleSpanRecord[] {
  let end = spans.length;
  while (end > 0 && (isLineEndSpaceSpan(spans[end - 1]!) || isClosingBreak(spans[end - 1]!))) {
    end -= 1;
  }
  const tail = spans.slice(end);
  if (!tail.some((span) => isLineEndSpaceSpan(span))) return justify(spans, available);
  if (end === 0) return spans;
  const tailWidth = tail.reduce((width, span) => width + span.box.width, 0);
  const aligned = justify(spans.slice(0, end), available - tailWidth);
  const last = aligned[aligned.length - 1]!;
  let x = last.box.x + last.box.width;
  return [
    ...aligned,
    ...tail.map((span) => {
      const placed = { ...span, box: { ...span.box, x } };
      x += span.box.width;
      return placed;
    }),
  ];
}
