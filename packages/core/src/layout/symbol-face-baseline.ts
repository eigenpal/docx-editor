// The baseline of a legacy symbol-encoded face, for paint.
//
// A character in such a face (`w:sym`, CT_Sym, §17.3.3.30, or run text in the face) is held as
// its Unicode twin, which a glyph fallback face can paint. Layout measures the named face: its
// line box sets the span's band. Paint splits that band above and below the baseline, and the
// fallback face would split it at another height, so a highlight (`w:highlight`, §17.3.2.15)
// slid off its text. Layout publishes the named face's baseline on the span instead.
import { lineBandText, type PendingLine } from './pending-line.ts';
import { styleForFontSlot } from './script-itemization.ts';
import { isSymbolEncodedFamily } from './symbol-encoding.ts';
import type { TextMeasurer } from './semantic-records.ts';

/** Publish `borderBaselinePt` on each visible span of `line` in a symbol-encoded face. */
export function publishSymbolFaceBaselines(
  line: Pick<PendingLine, 'spans'>,
  measurer: TextMeasurer
): void {
  const spans = line.spans;
  for (let index = 0; index < spans.length; index++) {
    const span = spans[index]!;
    // A bordered span publishes its own baseline with its border.
    if (span.style.border || span.style.hidden || !span.text) continue;
    if (/^[\r\n\f]+$/.test(span.text)) continue;
    const style = styleForFontSlot(span.style, span.fontSlot);
    if (!isSymbolEncodedFamily(style.fontFamily)) continue;
    const { baseline } = measurer.lineMetrics(style, lineBandText(span, span.text));
    if (span.borderBaselinePt !== baseline) spans[index] = { ...span, borderBaselinePt: baseline };
  }
}
