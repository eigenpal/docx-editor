// An East Asian face adds 15% of its ascent plus descent on each side.
// For a one-em face, round each side to whole font units. A taller face
// uses its own enlarged box only when the run names that face.
import { trustedFontBytes, type ResolvedFont } from './font-resource.ts';
import { HEAD_TAG, OS2_TAG, tableDirectoryBase, tableOffset } from './sfnt-tables.ts';

const CJK_LINE_BOX_FACTOR = 1.3;
const lineFactors = new WeakMap<ResolvedFont, number>();

// Zero for a face without East Asian code pages. Cache once per selected face.
function lineFactor(font: ResolvedFont): number {
  const cached = lineFactors.get(font);
  if (cached !== undefined) return cached;
  const bytes = trustedFontBytes(font);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const base = tableDirectoryBase(view, bytes.byteLength, font.faceIndex);
  const factor = base === null ? 0 : readLineFactor(view, base);
  lineFactors.set(font, factor);
  return factor;
}

function readLineFactor(view: DataView, base: number): number {
  // OS/2 code page bits 17–20 select the East Asian line spacing.
  const os2 = tableOffset(view, view.byteLength, base, OS2_TAG, 86);
  if (os2 === null || view.getUint16(os2) < 1 || !(view.getUint32(os2 + 78) & 0x001e0000)) return 0;
  const head = tableOffset(view, view.byteLength, base, HEAD_TAG, 54);
  const units = head === null ? 0 : view.getUint16(head + 18);
  if (units < 16 || units > 16384) return CJK_LINE_BOX_FACTOR;
  // w:rFonts (CT_Fonts, ECMA-376 Part 1 §17.3.2.26) selects the face.
  // Measured single spacing rounds each half of its extra leading in font
  // units before w:spacing (CT_Spacing, §17.3.1.33, ST_LineSpacingRule,
  // §17.18.48) scales the line. A 256-unit em takes 38 units on each side.
  return 1 + (2 * Math.round(units * 0.15)) / units;
}

/**
 * The single-spaced line of `font` at `sizePt`, with the CJK line rule applied.
 *
 * @param metrics - the face box plus `lineGap`, with the baseline below the gap.
 * @param drawnAsNamedFace - true when `font` is the family the run names, not a substitute
 *   for it and not a glyph fallback.
 */
export function cjkLineMetrics(
  font: ResolvedFont,
  sizePt: number,
  metrics: { height: number; baseline: number },
  lineGap: number,
  roundingTolerance: number,
  drawnAsNamedFace = false
): { height: number; baseline: number } {
  const faceBox = metrics.height - lineGap;
  const oneEm = Math.abs(faceBox - sizePt) <= roundingTolerance;
  if (!oneEm && !drawnAsNamedFace) return metrics;
  const factor = lineFactor(font);
  if (factor === 0) return metrics;
  // A named taller face scales its own box. Substitutes retain a larger native gap.
  const height = drawnAsNamedFace
    ? faceBox * (oneEm ? factor : CJK_LINE_BOX_FACTOR)
    : Math.max(metrics.height, sizePt * factor);
  const ascent = metrics.baseline - lineGap;
  return { height, baseline: ascent + (height - faceBox) / 2 };
}
