// The first line on a page under `w:suppressTopSpacing` (CT_OnOff, ECMA-376 Part 4, 14.8.3.43)
// and `w:suppressSpacingAtTopOfPage` (CT_OnOff, 14.8.3.41).
//
// An exact or at-least line height (`w:spacing` `w:lineRule`, Part 1, 17.3.1.33) adds space
// above a line's text. With the option, the body line that opens a page takes less of it: an
// exact line's baseline sits at most 9.6 pt below the line top, and an at-least line of height
// H rises by H - 9.6 pt. The line is shorter by the same amount, so the lines below it move up
// with it. Automatic line spacing is unchanged.
//
// `w:suppressSpacingAtTopOfPage` only ignores the at-least minimum: the line keeps its natural
// height and baseline, so a line taller than its minimum does not change. In the modes that
// read it, it replaces the other option, for exact lines too.

import { repositionInlineDrawingsForBaseline } from './inline-drawing-baseline.ts';
import { copyLineHangingPunctuation } from './line-hanging-punctuation.ts';
import type { ParagraphLineSpacing } from './paragraph-style.ts';
import type { PendingLine } from './pending-line.ts';

/** The baseline room an exact or at-least line keeps when it opens a page. */
const PAGE_TOP_BASELINE_PT = 9.6;

const trimmedLines = new WeakMap<PendingLine, PendingLine>();
/** Kept apart from {@link trimmedLines}: documents with other options can share a broken line. */
const linesWithoutMinimum = new WeakMap<PendingLine, PendingLine>();
const originalLines = new WeakMap<PendingLine, PendingLine>();

/** How far the line rule lifts a line that opens a page. */
function pageTopLift(spacing: ParagraphLineSpacing): number {
  if (spacing.rule === 'exact') return Math.max(0, 0.8 * spacing.value - PAGE_TOP_BASELINE_PT);
  if (spacing.rule === 'atLeast') return Math.max(0, spacing.value - PAGE_TOP_BASELINE_PT);
  return 0;
}

/** `original` at its natural height: the space that its at-least minimum adds above is gone. */
function withoutMinimum(original: PendingLine): PendingLine {
  const known = linesWithoutMinimum.get(original);
  if (known) return known;
  const lift = Math.min(original.minimumRise ?? 0, original.baseline, original.height);
  if (!(lift > 0)) return original;
  const { minimumRise: _rise, characterFillBand: band, ...rest } = original;
  const baseline = original.baseline - lift;
  const natural: PendingLine = copyLineHangingPunctuation(original, {
    ...rest,
    height: original.height - lift,
    baseline,
    leading: Math.max(0, original.leading - lift),
    drawings: [...repositionInlineDrawingsForBaseline(original.drawings, baseline)],
    ...(band ? { characterFillBand: { ...band, top: Math.max(0, band.top - lift) } } : {}),
  });
  linesWithoutMinimum.set(original, natural);
  originalLines.set(natural, original);
  return natural;
}

/**
 * `line` as it is placed: shortened when it opens a page under an option, and as broken
 * anywhere else. Asking again for the same line returns the same object.
 */
export function pageTopLine(
  line: PendingLine,
  spacing: ParagraphLineSpacing,
  cascade:
    { readonly suppressTopSpacing?: true; readonly suppressSpacingAtTopOfPage?: true } | undefined,
  opensPage: boolean
): PendingLine {
  const original = originalLines.get(line) ?? line;
  if (!opensPage) return original;
  if (cascade?.suppressSpacingAtTopOfPage) return withoutMinimum(original);
  if (cascade?.suppressTopSpacing !== true) return original;
  const known = trimmedLines.get(original);
  if (known) return known;
  const lift = Math.min(pageTopLift(spacing), original.baseline, original.height);
  if (!(lift > 0)) return original;
  const trimmed: PendingLine = {
    ...original,
    height: original.height - lift,
    baseline: original.baseline - lift,
  };
  trimmedLines.set(original, trimmed);
  originalLines.set(trimmed, original);
  return trimmed;
}
