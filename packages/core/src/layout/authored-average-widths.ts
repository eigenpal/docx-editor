import { FONT_SUBSTITUTIONS } from './font-substitution-table.ts';
import type { ResolvedRunStyle } from './run-style.ts';

// The reverse automatic-spacing gap is half the authored Latin face's OS/2 average width.
// Hosts usually lay these families out on a metric-compatible substitute, and a substitute
// keeps glyph advances, not this average, so the substitution table records the authored value
// (`averageWidths`). Units are 2048ths of an em for [regular, bold, italic, bold italic].
const AVERAGE_WIDTHS: ReadonlyMap<string, readonly [number, number, number, number]> = new Map(
  FONT_SUBSTITUTIONS.flatMap((row) =>
    row.averageWidths ? [[row.family.toLowerCase(), row.averageWidths] as const] : []
  )
);

/**
 * Whether a run's own advances can carry a derived reverse gap at all. The metric belongs to the
 * face, so authored character spacing does not change it; `automaticTextGap` adds that part.
 */
export function reverseGapStyleEligible(style: ResolvedRunStyle): boolean {
  return (
    !!style &&
    Number.isFinite(style.fontSizePt) &&
    style.fontSizePt > 0 &&
    style.shaping?.direction !== 'rtl' &&
    (!style.verticalAlign || style.verticalAlign === 'baseline') &&
    (style.horizontalScalePercent === undefined || style.horizontalScalePercent === 100)
  );
}

/** The reverse gap from the recorded average width of the authored family, if known. */
export function knownFamilyReverseGap(style: ResolvedRunStyle): number | undefined {
  if (!reverseGapStyleEligible(style)) return;
  const widths = AVERAGE_WIDTHS.get(style.fontFamily?.trim().toLowerCase() ?? '');
  if (!widths) return;
  const average = widths[(style.bold ? 1 : 0) + (style.italic ? 2 : 0)]!;
  return (style.fontSizePt * average) / 2048 / 2;
}
