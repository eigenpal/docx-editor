// The advance of the spaces that end a line, for paint.
//
// A line's highlight (`w:highlight`, §17.3.2.15), character shading (`w:shd`, §17.3.2.32),
// underline (`w:u`, §17.3.2.40), and strikethrough (`w:strike`, §17.3.2.37) stop at its last
// visible character. When that character's span ends in spaces, paint must know how wide they
// are, and only layout holds the measurer. Layout publishes the advance on the span.
import type { PendingLine } from './pending-line.ts';
import { styleForFontSlot } from './script-itemization.ts';
import type { TextMeasurer } from './semantic-records.ts';
import { withoutLineEndWhitespace } from './trailing-spaces.ts';

/** Publish `lineEndBlankPt` on the last span of `line` with visible text, and on no other. */
export function publishLineEndBlank(
  line: Pick<PendingLine, 'spans'>,
  measurer: TextMeasurer
): void {
  const spans = line.spans;
  let last = spans.length - 1;
  for (; last >= 0; last -= 1) {
    const span = spans[last]!;
    if (span.lineEndWhitespace || span.box.width <= 0.001) continue;
    if (withoutLineEndWhitespace(span.text).length > 0) break;
  }
  for (let index = 0; index < spans.length; index++) {
    const span = spans[index]!;
    const visible = index === last ? withoutLineEndWhitespace(span.text).length : span.text.length;
    const blank =
      index === last && visible < span.text.length
        ? Math.min(
            span.box.width,
            measurer.measure(span.text.slice(visible), styleForFontSlot(span.style, span.fontSlot))
          )
        : undefined;
    if (span.lineEndBlankPt === blank) continue;
    if (blank === undefined) {
      const { lineEndBlankPt: _stale, ...rest } = span;
      spans[index] = rest;
    } else spans[index] = { ...span, lineEndBlankPt: blank };
  }
}
