import { endsWithJustificationSlot, withoutTrailingSpaces } from './trailing-spaces.ts';
import { insideFitTextGroup } from './fit-text-groups.ts';
import { splitPunctuationSpaces } from './span-parts.ts';
import { measureDisplayText } from './run-style.ts';
import { styleForFontSlot } from './script-itemization.ts';
import type { StyleSpanRecord, TextMeasurer } from './semantic-records.ts';

export type SpaceStretch = 'equal' | 'legacy' | 'proportional';

/**
 * A single U+00A0 between letters in w:t (CT_Text, ECMA-376 Part 1
 * §17.3.3.31) joins the words. A run boundary must not make that space
 * expand during justification (w:jc, CT_Jc, §17.3.1.13). Keep the legacy
 * rules for punctuation and repeated spaces. Read at most one letter on
 * each side, including a possible surrogate pair.
 */
function joinsLetters(spans: readonly StyleSpanRecord[], index: number): boolean {
  const left = spans[index - 1]!.text;
  if (!left.endsWith('\u00a0')) return false;
  const before = left.length === 1 ? spans[index - 2]?.text.slice(-2) : left.slice(-3, -1);
  return !!before && /\p{L}$/u.test(before) && /^\p{L}/u.test(spans[index]!.text);
}

/**
 * ECMA-376 Part 1, 17.3.1.13 and 17.18.44, w:jc (CT_Jc, ST_Jc `both`),
 * justifies inter-word spaces. The advance includes w:spacing (CT_SignedTwipsMeasure,
 * Part 1, 17.3.2.35) and w:w (CT_TextScale, Part 1, 17.3.2.43).
 *
 * In modern modes the measured gap first grows by up to half its advance.
 * Each gap takes an equal share of the rest. For example, 4 and 8 pt
 * spaces take 1 and 2 pt of a 3 pt surplus, or 5 and 7 pt of a 12 pt surplus.
 * The gap moves the following spans. Its source span keeps its natural width.
 */
export function stretchSpaceSlots(
  spans: readonly StyleSpanRecord[],
  measurer: TextMeasurer,
  slack: number,
  slotEnd: number,
  stretch: SpaceStretch,
  distributed: boolean,
  paragraphRtl: boolean
): readonly StyleSpanRecord[] | null {
  // Only spaces before visible text take slack. A run boundary on its own
  // keeps its position, as do tabs and trailing whitespace.
  const legacyWords = stretch === 'legacy' && !paragraphRtl && !distributed;
  if (legacyWords) {
    const split = splitPunctuationSpaces(spans, slotEnd, measurer);
    slotEnd += split.length - spans.length;
    spans = split;
  }
  const gapBefore: number[] = [];
  // Spaces before a distributed line's first character keep their advance.
  let slotStart = 1;
  if (distributed) {
    while (slotStart < slotEnd && withoutTrailingSpaces(spans[slotStart - 1]!.text) === '')
      slotStart += 1;
  }
  for (let index = slotStart; index < slotEnd; index += 1) {
    // A space inside a fitted group is not a slot: the group keeps its stated width.
    if (insideFitTextGroup(spans[index - 1]!, spans[index]!)) continue;
    if (!endsWithJustificationSlot(spans[index - 1]!.text, stretch === 'legacy')) continue;
    if (legacyWords && joinsLetters(spans, index)) continue;
    gapBefore.push(index);
  }
  if (!gapBefore.length) return null;
  const equal = slack / gapBefore.length;
  const gaps =
    stretch === 'proportional' && !distributed && !paragraphRtl && gapBefore.length > 1
      ? proportionalGaps(spans, gapBefore, measurer, slack)
      : undefined;
  let next = 0;
  let shift = 0;
  return spans.map((span, index) => {
    if (index === gapBefore[next]) {
      shift += gaps?.[next] ?? equal;
      next++;
    }
    return shift === 0 ? span : { ...span, box: { ...span.box, x: span.box.x + shift } };
  });
}

function proportionalGaps(
  spans: readonly StyleSpanRecord[],
  gapBefore: readonly number[],
  measurer: TextMeasurer,
  slack: number
): readonly number[] | undefined {
  // Equal spaces share the surplus equally at every size. Avoid measuring
  // any extra glyphs for the common case of a single style.
  const first = spans[gapBefore[0]! - 1]!;
  if (
    gapBefore.every((index) => {
      const prior = spans[index - 1]!;
      return prior.style === first.style && prior.fontSlot === first.fontSlot;
    })
  )
    return undefined;
  const widths = gapBefore.map((index) => {
    const prior = spans[index - 1]!;
    const style = styleForFontSlot(prior.style, prior.fontSlot);
    return Math.max(0, measureDisplayText(' ', style, measurer));
  });
  if (widths.every((width) => width === widths[0])) return undefined;
  const total = widths.reduce((sum, width) => sum + width, 0);
  if (!Number.isFinite(total) || total <= 0) return undefined;
  const ratio = Math.min(0.5, slack / total);
  const remainder = Math.max(0, slack - ratio * total) / gapBefore.length;
  return widths.map((width) => width * ratio + remainder);
}
