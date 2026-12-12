/**
 * `text` without its trailing U+0020 spaces.
 *
 * A backward scan, not `/ +$/`: a backtracking engine retries that pattern from every
 * space of a run that does not reach the end, so run text with a long inner space run
 * costs quadratic time on every layout pass.
 */
export function withoutTrailingSpaces(text: string): string {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 0x20) end -= 1;
  return text.slice(0, end);
}

/**
 * `text` without the whitespace that may hang at a line end when it overflows: the trailing
 * run of U+0020 spaces and zero-width spaces, from its first U+0020 on. A zero-width space
 * glues to the space before it (no break between them), so `word` + space + U+200B hangs
 * as one space would; zero-width spaces with no space before them stay. A space before a
 * zero-width space that fits the line is content, so alignment reads `withoutTrailingSpaces`.
 * One backward scan, linear in the run.
 */
export function withoutLineEndWhitespace(text: string): string {
  let start = text.length;
  while (start > 0) {
    const unit = text.charCodeAt(start - 1);
    if (unit !== 0x20 && unit !== 0x200b) break;
    start -= 1;
  }
  const firstSpace = text.indexOf(' ', start);
  return firstSpace < 0 ? text : text.slice(0, firstSpace);
}

/**
 * Whether `text` ends in a space, ignoring zero-width spaces after it: a justification slot,
 * and a space whose width depends on whether it hangs.
 */
export function endsWithSpaceSlot(text: string): boolean {
  return withoutTrailingZeroWidthSpaces(text).endsWith(' ');
}

/**
 * `text` without trailing zero-width spaces. A span that ends in a space and then a zero-width
 * space ends in that space for justification, underline, and caret purposes: the zero-width
 * space takes no room.
 */
export function withoutTrailingZeroWidthSpaces(text: string): string {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 0x200b) end -= 1;
  return end === text.length ? text : text.slice(0, end);
}

/**
 * True when a span's trailing U+0020 is an inter-word slot that can stretch.
 *
 * Paint reapplies justification as CSS `word-spacing` on those same spaces. Inserting layout
 * slack at every style-span boundary (tabs, run splits mid-phrase) put gaps where paint has
 * none and shifted every later span — caret mid-word drifted by a multiple of the step while
 * the highlight (DOM) stayed on the glyphs.
 */
export function endsWithJustificationSlot(text: string, noBreakSpacesStretch: boolean): boolean {
  // A zero-width space after the space takes no room; the space is still the slot.
  const visible = withoutTrailingZeroWidthSpaces(text);
  // Under `noBreakSpacesStretch` a no-break space (U+00A0) in run text (`w:t`, CT_Text,
  // ECMA-376 Part 1 §17.3.3.31) that ends a span is a slot too, on a justified line (`w:jc`,
  // CT_Jc, §17.3.1.13; ST_Jc `both`, §17.18.44). See splitPunctuationSpaces for internal slots.
  return visible.endsWith(' ') || (noBreakSpacesStretch && visible.endsWith('\u00a0'));
}
