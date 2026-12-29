// Spaces that a line spreads as characters, in the compatibility modes before 15.
//
// With `w:balanceSingleByteDoubleByteWidth` (CT_OnOff, ECMA-376 Part 1 §17.15.3.3), a U+0020 in
// `w:t` (CT_Text, §17.3.3.31) between two East Asian characters is half as wide as a full-width
// character. On a justified or distributed line (`w:jc` `both` or `distribute`, CT_Jc,
// §17.3.1.13; ST_Jc, §17.18.44) it then stretches as any other character does: the slack goes in
// equal steps to every boundary of the text, also to the ones before and between the spaces,
// and no space takes a share of its own first. The standard does not state this division; it
// was measured in modes 12 and 14, on lines of ideographs, full-width punctuation, and spaces.
//
// The rule covers one sequence of spaces at a time, with an East Asian character on both sides.
// Every other space keeps the ordinary rules: beside Latin text, Hangul, Korean-language text
// or right-to-left text, at a line edge, beside a tab, an object or a no-break space, in a
// fitted group, and where the text has character spacing of its own (`w:spacing`,
// CT_SignedTwipsMeasure, §17.3.2.35).
import { hasBalancedWidth, unwidenedStyle } from './balanced-space-widths.ts';
import { justifyCjkSpans } from './cjk-justify.ts';
import { isCjk, isHangul } from './cjk-paragraph-breaks.ts';
import { eastAsianLanguage, isKorean } from './cjk-typography.ts';
import { distributeLineCharacters, spacesAbsorbSlack } from './distributed-character-spacing.ts';
import type { DistributedSpacing } from './distributed-spacing.ts';
import { fitTextGroupOf } from './fit-text-groups.ts';
import { layoutDerivedSpacingStyleForEditing } from './layout-derived-spacing.ts';
import type { StyleSpanRecord, TextMeasurer } from './semantic-records.ts';
import { isSplittableSpan, splitSpanParts, type SpanPart } from './span-parts.ts';

/** Marks, controls and joiners: never the character beside a space. */
const NOT_A_NEIGHBOR = /[\p{M}\p{Cc}\p{Cf}]/u;
const MARK = /\p{M}/u;
const SEPARATOR = /\p{Z}/u;

/** Whether the span's text can take the rule: left to right, not Korean, not spaced or fitted. */
function plainEastAsianRun(span: StyleSpanRecord): boolean {
  return (
    span.style.shaping?.direction !== 'rtl' &&
    fitTextGroupOf(span) === undefined &&
    layoutDerivedSpacingStyleForEditing(unwidenedStyle(span.style)).characterSpacingPt === 0 &&
    !isKorean(eastAsianLanguage(span.props))
  );
}

/** East Asian as in justification: by code point, or by the East Asian font slot. */
function isEastAsianNeighbor(span: StyleSpanRecord, character: string): boolean {
  const codePoint = character.codePointAt(0)!;
  if (NOT_A_NEIGHBOR.test(character) || isHangul(codePoint)) return false;
  return isCjk(codePoint) || (span.fontSlot === 'eastAsia' && !SEPARATOR.test(character));
}

interface SpacedLine {
  readonly spans: readonly StyleSpanRecord[];
  readonly slotEnd: number;
  /** The one-space spans of `spans` that stretch as characters. */
  readonly characters: ReadonlySet<StyleSpanRecord>;
}

/**
 * Give each space of `spans[0, slotEnd)` that stretches as a character a span of its own. Null
 * when the line has none.
 */
function splitCharacterSpaces(
  spans: readonly StyleSpanRecord[],
  measurer: TextMeasurer,
  slotEnd: number
): SpacedLine | null {
  /** The offsets of these spaces in their span's text. */
  const found = new Map<number, number[]>();
  /** Whether the visible character before the current position is an East Asian neighbor. */
  let opened = false;
  /** The open sequence of spaces. */
  let run: { readonly index: number; readonly offset: number }[] = [];
  const close = (closes: boolean) => {
    if (
      opened &&
      closes &&
      [...new Set(run.map((space) => space.index))].every((index) => {
        const span = spans[index]!;
        return (
          isSplittableSpan(span) && plainEastAsianRun(span) && hasBalancedWidth(span, measurer)
        );
      })
    )
      for (const { index, offset } of run) {
        const offsets = found.get(index);
        if (offsets) offsets.push(offset);
        else found.set(index, [offset]);
      }
    run = [];
  };
  for (let index = 0; index < slotEnd; index += 1) {
    const span = spans[index]!;
    const plain = span.text !== '' && plainEastAsianRun(span);
    let offset = 0;
    for (const character of span.text) {
      if (character === ' ') run.push({ index, offset });
      // A combining mark belongs to the character before it.
      else if (run.length > 0 || !MARK.test(character)) {
        const neighbor = plain && isEastAsianNeighbor(span, character);
        if (run.length > 0) close(neighbor);
        opened = neighbor;
      }
      offset += character.length;
    }
    // An object without text stands between the characters.
    if (span.text === '' && span.box.width > 0) {
      run = [];
      opened = false;
    }
  }
  if (found.size === 0) return null;
  const split: StyleSpanRecord[] = [];
  const characters = new Set<StyleSpanRecord>();
  spans.forEach((span, index) => {
    const offsets = found.get(index);
    if (!offsets) return void split.push(span);
    const parts: SpanPart[] = [];
    let from = 0;
    for (const offset of offsets) {
      if (offset > from) parts.push({ from, to: offset });
      parts.push({ from: offset, to: offset + 1 });
      from = offset + 1;
    }
    if (from < span.text.length) parts.push({ from, to: span.text.length });
    const pieces = parts.length > 1 ? splitSpanParts(span, parts, measurer) : [span];
    const spaces = new Set(offsets);
    pieces.forEach((piece, at) => {
      split.push(piece);
      if (spaces.has(parts[at]!.from)) characters.add(piece);
    });
  });
  return { spans: split, slotEnd: slotEnd + split.length - spans.length, characters };
}

/**
 * Stretch a line, or the part of one after its last tab, by `slack` with its balanced spaces as
 * characters. The parameters are those of the ordinary rules (`paragraph-alignment.ts`). Null
 * when no space takes the rule, when a tab or a float reserves a position, or when the other
 * spaces of a distributed line take all the slack: the ordinary rules then apply.
 */
export function stretchBalancedCharacters(
  spans: readonly StyleSpanRecord[],
  measurer: TextMeasurer,
  slack: number,
  slotEnd: number,
  distributed: DistributedSpacing | undefined,
  spreads: boolean
): readonly StyleSpanRecord[] | null {
  if (!spans.some((span) => span.text.includes(' '))) return null;
  if (spans.some((span) => span.text.includes('\t') || span.wrapAdvanceBefore)) return null;
  const line = splitCharacterSpaces(spans, measurer, slotEnd);
  if (!line) return null;
  if (spreads && distributed !== undefined && distributed !== 'spaces')
    return spacesAbsorbSlack(
      line.spans,
      measurer,
      slack,
      line.slotEnd,
      distributed,
      line.characters
    )
      ? null
      : distributeLineCharacters(
          line.spans,
          measurer,
          slack,
          line.slotEnd,
          distributed,
          line.characters
        );
  return justifyCjkSpans(line.spans, measurer, slack, distributed, line.characters);
}
