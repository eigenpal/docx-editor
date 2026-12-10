// The spaces that end a line carry none of its run formatting.
//
// A line's highlight (`w:highlight`, CT_Highlight, §17.3.2.15), character shading (`w:shd`,
// CT_Shd, §17.3.2.32), underline (`w:u`, CT_Underline, §17.3.2.40), and strikethrough
// (`w:strike`, CT_OnOff, §17.3.2.37) end at its last visible character. The spaces after it,
// at the end of a wrapped line or of a paragraph, hang past the text and stay unformatted.
// Spaces inside the line keep their formatting. The glyphs, the span boxes, and the caret
// edges keep their places; only the formatting stops. Screen paint clips the formatting and the
// PDF writer shortens it, so both outputs read one rule, {@link lineEndBlankWidth}.
import type { StyleSpanRecord } from '../layout/semantic-records.ts';
import { withoutLineEndWhitespace } from '../layout/trailing-spaces.ts';

/**
 * The span fields {@link lineEndBlankLength} reads: a `StyleSpanRecord` satisfies it.
 *
 * @internal
 */
export interface LineEndBlankSpan {
  readonly text: string;
  readonly box: { readonly width: number };
  /** The measured advance of the span's trailing spaces, published by layout. */
  readonly lineEndBlankPt?: number;
  readonly style: { readonly shaping?: unknown };
}

/**
 * The line fields {@link lineEndBlankLength} reads: a `LineRecord` satisfies it.
 *
 * @internal
 */
export interface LineEndBlankLine {
  readonly spans: readonly LineEndBlankSpan[];
  readonly drawings?: readonly unknown[];
}

/** The last span of each line that has visible text, by line; -1 for a line without one. */
const lastInkByLine = new WeakMap<LineEndBlankLine, number>();

function lastInkIndex(line: LineEndBlankLine): number {
  const known = lastInkByLine.get(line);
  if (known !== undefined) return known;
  let index = line.spans.length - 1;
  // A break or a span of spaces alone is no visible text. Clipped full-width spaces (U+3000)
  // are: they carry their underline to the margin.
  for (; index >= 0; index -= 1) {
    const span = line.spans[index]!;
    if (span.box.width <= 0.001) continue;
    if (withoutLineEndWhitespace(span.text).length > 0) break;
  }
  lastInkByLine.set(line, index);
  return index;
}

/**
 * Whether the rule applies to `line`. A line with shaped (bidirectional or complex-script) runs
 * places its spans out of logical order, and an inline picture is visible content that the
 * spans do not show, so on those lines every space keeps its formatting, as before.
 */
function trimsLineEnd(line: LineEndBlankLine): boolean {
  if ((line.drawings?.length ?? 0) > 0) return false;
  return !line.spans.some((each) => each.style.shaping !== undefined);
}

/**
 * How many UTF-16 code units at the end of `span` are line-end blank: the spaces after the
 * last visible character of `line`, which carry no highlight, shading, underline, or
 * strikethrough. The whole text when the span lies past that character; zero for a span
 * before it, and on a line the rule leaves alone ({@link trimsLineEnd}).
 *
 * @internal
 */
export function lineEndBlankLength(line: LineEndBlankLine, span: LineEndBlankSpan): number {
  const index = line.spans.indexOf(span as StyleSpanRecord);
  if (index < 0 || !trimsLineEnd(line)) return 0;
  const last = lastInkIndex(line);
  if (index > last) return span.text.length;
  if (index < last) return 0;
  return span.text.length - withoutLineEndWhitespace(span.text).length;
}

/**
 * The width, in points, at the end of `span` that its highlight, shading, underline, and
 * strikethrough leave unpainted: its whole box past the line's last visible character, the
 * advance of its trailing spaces that layout measured (`lineEndBlankPt`) for the span holding
 * that character, and zero otherwise.
 *
 * @internal
 */
export function lineEndBlankWidth(line: LineEndBlankLine, span: LineEndBlankSpan): number {
  const length = lineEndBlankLength(line, span);
  if (length === 0) return 0;
  if (length >= span.text.length) return span.box.width;
  return Math.min(span.box.width, Math.max(0, span.lineEndBlankPt ?? 0));
}

/**
 * Stop a painted span's highlight, shading, underline, and strikethrough before its `blank`, on
 * screen. A span of spaces alone loses its fill and decoration; its text, caret edges, and
 * selection band stay. The span that holds the last visible character keeps its fill only
 * across its visible width, as a sized background, so its glyphs and selection are never
 * clipped. Its decoration, which the browser draws across the whole text, is clipped there.
 *
 * @internal
 */
export function paintLineEndBlank(
  painted: HTMLElement,
  span: LineEndBlankSpan & { readonly style: { readonly horizontalScalePercent: number } },
  blank: number,
  scale: number
): void {
  if (blank >= span.box.width - 0.001) {
    painted.style.removeProperty('background-color');
    painted.style.removeProperty('background-image');
    for (const element of [painted, ...painted.querySelectorAll<HTMLElement>('*')])
      element.style.removeProperty('text-decoration-line');
    painted.style.textDecorationLine = 'none';
    return;
  }
  const horizontalScale = painted.style.transform ? span.style.horizontalScalePercent / 100 : 1;
  const kept = Math.max(0, ((span.box.width - blank) * scale) / horizontalScale);
  const fill = painted.style.backgroundColor;
  if (fill) {
    painted.style.backgroundImage = `linear-gradient(${fill}, ${fill})`;
    painted.style.backgroundSize = `${kept}px 100%`;
    painted.style.backgroundRepeat = 'no-repeat';
    painted.style.removeProperty('background-color');
  }
  const decorated = [painted, ...painted.querySelectorAll<HTMLElement>('*')].some(
    (element) => element.style.textDecorationLine && element.style.textDecorationLine !== 'none'
  );
  if (decorated) painted.style.clipPath = `inset(-1em calc(100% - ${kept}px) -1em -1em)`;
}
