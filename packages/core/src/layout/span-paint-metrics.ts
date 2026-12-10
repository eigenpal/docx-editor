/**
 * Measurements layout publishes on a span for the painters, in points. They place ink, borders,
 * and run formatting; they never move the span box, which stays the selection band.
 * @public
 */
export interface SpanPaintMetrics {
  /**
   * Horizontal ink displacement in points from box.x, before drawing the glyphs.
   * CJK opening punctuation removes its left side bearing; its advance and caret
   * boundaries remain box-based. Zero marks trailing-bearing compression with no
   * ink displacement. Exporters must apply this offset to the ink origin.
   */
  readonly glyphOffsetPt?: number;
  /**
   * Measured face baseline, from the band top: character-border geometry, and the highlight
   * band of a symbol-face span that a glyph fallback face paints.
   */
  readonly borderBaselinePt?: number;
  /**
   * The advance of the spaces that end this span's line inside the span. Set on the line's
   * last span with visible text when it ends in spaces. Those spaces carry no highlight,
   * shading, underline, or strikethrough (`lineEndBlankWidth` in the output lane).
   */
  readonly lineEndBlankPt?: number;
}
