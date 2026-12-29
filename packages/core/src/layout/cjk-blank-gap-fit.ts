// Fitting a Simplified Chinese character that follows spaces. With
// `w:balanceSingleByteDoubleByteWidth` (CT_OnOff, ECMA-376 Part 1 §17.15.3.3) each U+0020 in
// `w:t` is half an em wide. When `w:characterSpacingControl` (CT_CharacterSpacing, §17.15.1.18)
// is `compressPunctuation`, the spaces before the character count as room on the line, and a
// closing mark that `w:kinsoku` (CT_OnOff, §17.3.1.16) keeps with it hangs (`w:overflowPunct`,
// CT_OnOff, §17.3.1.21) only when compression cannot keep it inside, or when it overflows by less
// than its blank half. Measured in compatibility modes 12 and 15, on justified lines of
// ideographs, full-width punctuation, and spaces.
import type { PendingLine } from './pending-line.ts';
import type { StyleSpanRecord, TextMeasurer } from './semantic-records.ts';
import type { Cell } from './cjk-optical-cell.ts';
import { TOLERANCE } from './cjk-optical-cell.ts';
import {
  eastAsianLanguage,
  isTraditionalChinese,
  type CjkParagraphTypography,
} from './cjk-typography.ts';
import type { FieldAwarePiece } from './field-pieces.ts';
import { blankSideHangingAdvance } from './hanging-mark-blanks.ts';
import { measureDisplayText } from './run-style.ts';
import { styleForFontSlot } from './script-itemization.ts';
import { withoutTrailingSpaces } from './trailing-spaces.ts';

/** One ideograph, alone or with a closing mark whose trailing half can compress. */
const HAN_GROUP = /^\p{Script=Han}[、。〉》」』】〕〗〙〛），．］｝]?$/u;
/** The text the rule was measured on: ideographs, full-width punctuation, quotes, and spaces. */
const MEASURED_TEXT =
  /^[\p{Script=Han} \u3000-\u3002\u3008-\u3011\u3014-\u301b\u2018\u2019\u201c\u201d！（），．：；？［］｛｝]+$/u;

export interface BlankGap {
  /** The line with the spaces before the group at their whole advances, not clipped. */
  readonly line: PendingLine;
  /** The width left on the line before those spaces. */
  readonly room: number;
}

/**
 * The spaces that end `line` before the group `candidates`, or undefined when the ordinary
 * fitting rules apply. Reads the last span first, so a line without trailing spaces costs
 * nothing more.
 */
export function blankGapBefore(
  line: PendingLine,
  candidates: readonly StyleSpanRecord[],
  available: number,
  measurer: TextMeasurer,
  policy: CjkParagraphTypography | undefined
): BlankGap | undefined {
  if (!line.spans.at(-1)?.text.endsWith(' ')) return undefined;
  const settings = policy?.settings;
  if (
    settings?.balancedWidths !== true ||
    settings.compression !== 'compressPunctuation' ||
    settings.alternateLineEndFit === true ||
    line.drawings.length > 0 ||
    !HAN_GROUP.test(candidates.map((candidate) => candidate.text).join('')) ||
    !candidates.every(({ props, style }) => {
      const language = eastAsianLanguage(props);
      return (
        /^zh(-|$)/.test(language ?? '') &&
        !isTraditionalChinese(language) &&
        style.characterSpacingPt === 0
      );
    }) ||
    !line.spans.every((span) => MEASURED_TEXT.test(span.text))
  )
    return undefined;
  const spans = line.spans.slice();
  let blankWidth = 0;
  let clipped = 0;
  let index = spans.length;
  let visible = '';
  while (index > 0 && !visible) {
    const span = spans[index - 1]!;
    visible = withoutTrailingSpaces(span.text);
    const count = span.text.length - visible.length;
    if (count === 0) break;
    const face = styleForFontSlot(span.style, span.fontSlot);
    const width = measureDisplayText(span.text.slice(visible.length), face, measurer);
    // Only untracked, unscaled spaces at the balanced width were measured.
    if (Math.abs(width - (count * face.fontSizePt) / 2) > TOLERANCE) return undefined;
    blankWidth += width;
    index -= 1;
    if (visible) break;
    // A space past the margin was clipped: give back its advance.
    const { lineEndWhitespace: _clipped, ...whole } = span;
    clipped += width - span.box.width;
    spans[index] = { ...whole, box: { ...span.box, width } };
  }
  // Spaces that open the line are not a gap between characters.
  if (!visible) return undefined;
  for (index += 1; index < spans.length; index++) {
    const { x, width } = spans[index - 1]!.box;
    spans[index] = { ...spans[index]!, box: { ...spans[index]!.box, x: x + width } };
  }
  const width = line.width + clipped;
  const room = available - (width - blankWidth);
  return room < -TOLERANCE ? undefined : { line: { ...line, spans, width }, room };
}

/** The cells without the spaces that end the line, which the expansion gate does not spread. */
export function withoutBlankGap(cells: readonly Cell[], sourceCount: number): readonly Cell[] {
  let end = cells.length;
  while (end > 0 && cells[end - 1]!.sourceIndex >= sourceCount) end -= 1;
  let start = end;
  while (start > 0 && withoutTrailingSpaces(cells[start - 1]!.span.text) === '') start -= 1;
  return [...cells.slice(0, start), ...cells.slice(end)];
}

/** How a fit after spaces places the final mark. */
export interface BlankGapPlacement {
  /** The final mark keeps its whole advance inside; its overflow must exceed its blank half. */
  readonly keepsFinal?: true;
  readonly hangAdvance?: number;
}
/** The mark that ends a group: `piece` holds the last character of `text`. */
export interface BlankGapMark {
  readonly text: string;
  readonly piece: FieldAwarePiece;
  readonly policy: CjkParagraphTypography | undefined;
}
/**
 * The placements to try, in order: the whole mark inside, then without its blank half, then
 * hanging. A mark that may not hang gives up its blank half first. A mark whose hang alone
 * absorbs `overflow` needs no fit to hang. There is no placement when the mark hangs its whole
 * blank half and that leaves room on the line: the line then needs no compression, and `w:jc`
 * (CT_Jc, §17.3.1.13) stretches the text before the mark over the room.
 */
export function blankGapPlacements(
  hangAdvance: number | undefined,
  overflow: number,
  { text, piece, policy }: BlankGapMark
): readonly BlankGapPlacement[] {
  if (hangAdvance === undefined) return [{}];
  const hung = blankSideHangingAdvance(text, piece, hangAdvance, overflow, policy);
  if (hung < hangAdvance && hung > overflow + TOLERANCE) return [];
  return [
    { keepsFinal: true },
    {},
    ...(overflow > hangAdvance + TOLERANCE ? [{ hangAdvance }] : []),
  ];
}
