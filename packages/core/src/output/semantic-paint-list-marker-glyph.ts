// The text band and the text of a glyph list marker (`w:lvlText`, CT_LevelText, ECMA-376
// Part 1, 17.9.11). The marker box itself is placed by `paintListMarker` in semantic-paint.

import type { ParagraphFragmentRecord } from '../layout/semantic-records.ts';
import { emptyLineBand } from './semantic-paint-empty-line.ts';

/** The vertical bands, in points, of the glyph beside the paragraph's first line. */
export interface ListMarkerGlyphBand {
  readonly leading: number;
  readonly glyphBand: number;
  readonly trailing: number;
}

/**
 * Mirror `paintLine`: content band at the top (plus any above-leading), auto extras as
 * padding-bottom so the marker shares the text baseline on spaced lines.
 */
export function listMarkerGlyphBand(fragment: ParagraphFragmentRecord): ListMarkerGlyphBand {
  const marker = fragment.marker!;
  // The marker belongs to the paragraph's FIRST line, which is the line it is drawn beside.
  const firstLine = fragment.lines[0];
  const leading = firstLine?.leading ?? 0;
  // The same band `paintLine` gives the text beside it, including its EMPTY-line arm: a list
  // item with no runs — the one Enter has just opened, and every blank item in a list — has
  // no spans to take a height from, and `Math.max` over none collapsed the band to zero. The
  // browser then centred the marker glyph on a zero-height line box and drew it half a line
  // ABOVE its own row, overlapping the item before it until the next edit repainted.
  const band = firstLine
    ? Math.max(
        leading,
        ...firstLine.spans.map((span) => span.box.height + leading),
        emptyLineBand(firstLine)
      )
    : marker.box.height;
  const glyphBand = Math.min(band, marker.box.height);
  return { leading, glyphBand, trailing: Math.max(0, marker.box.height - glyphBand) };
}

/**
 * Show list marker text without a text node in the editable line.
 *
 * The core stylesheet draws the attribute value as generated content
 * (`.docx-list-marker [data-docx-marker-text]::before`). A marker text node in a non-editable
 * span near an empty editable line makes the browser lose an input-method composition that
 * starts in that line, so the composed characters are dropped (#2227). Generated content is
 * not a DOM node, so the composition stays in the line. `attr()` shows the value as plain
 * text: the value is never parsed as markup or as CSS.
 */
export function mountListMarkerText(host: HTMLElement, text: string): void {
  host.dataset.docxMarkerText = text;
}
