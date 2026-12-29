// Paragraph spacing without the HTML rules: `w:doNotUseHTMLParagraphAutoSpacing` (§17.15.3).
//
// By default the larger of one paragraph's after-spacing and the next one's before-spacing
// separates them, and automatic spacing is the HTML `<p>` margin. With the setting on, the two
// gaps add up, and automatic spacing keeps the authored measurement (`paragraphSpacing`).
// The setting lives in `settings.xml`, outside every paragraph's property chain, so the style
// cascade reads it once (the `fixedParagraphSpacing` compatibility rule) and carries it; its
// cache token covers it.

/** The settings-derived part of the paragraph spacing rules. */
export interface AdjacentParagraphSpacingSettings {
  /**
   * Adjacent after- and before-spacing add up rather than collapse to the larger one, and
   * automatic spacing keeps the authored measurement.
   */
  readonly fixedParagraphSpacing?: true;
}

/**
 * The part of a paragraph's after-spacing that the next paragraph's before-spacing collapses
 * against. Flow cursors carry this value, so every placement site that collapses the two
 * gaps adds them instead when the document says so.
 */
export function collapsingSpaceAfter(
  after: number,
  settings: AdjacentParagraphSpacingSettings | undefined
): number {
  return settings?.fixedParagraphSpacing ? 0 : after;
}

/**
 * The space after that a paragraph's space before collapses against when the paragraph does not
 * fit its column and opens the next one (`w:cols`, CT_Columns, ECMA-376 Part 1 §17.6.4).
 * `columnTop` is the flow position after the advance.
 *
 * In a continuous section (`w:type`, CT_SectType, §17.6.22) that starts below the page top, the
 * two paragraphs still collapse their spacing (`w:spacing`, CT_Spacing, §17.3.1.33): only the
 * excess of the space before shows at the top of the later column. The standard does not state
 * this case. The rule applies in compatibility modes 11, 14, and 15. A column or
 * sheet that opens at the page top has its own rule, so nothing carries there.
 *
 * The same space opens the column when some lines fit but `w:widowControl` or `w:keepLines`
 * (CT_OnOff, §17.3.1.44 and §17.3.1.14) moves the whole paragraph there. The test for mode 15
 * shows it. The rest of a paragraph that splits opens the column without space.
 */
export function columnOpeningSpaceAfter(spaceAbove: number, columnTop: number): number {
  return columnTop > 0 ? spaceAbove : 0;
}
