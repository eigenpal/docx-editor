// Shaped runs for documents that share a shaper, without keeping any document's font file.
//
// A shaped run names its face (`fontSpans[].font`), and that font object owns the whole font
// file. A shaper shared by many documents must not cache such a run: one short text would keep
// one document's font file for as long as the entry lives, outside every byte budget.

import { trustedFontBytes, type ResolvedFont } from './font-resource.ts';
import type { ShapedRun } from './shaped-run.ts';

/** A shaped run without its font spans: the part that is equal for every copy of its face. */
export type FontFreeRun = Omit<ShapedRun, 'fontSpans'>;

const withFont = (shape: FontFreeRun, font: ResolvedFont): ShapedRun =>
  Object.freeze({
    text: shape.text,
    direction: shape.direction,
    bidiLevel: shape.bidiLevel,
    glyphs: shape.glyphs,
    exactAdvancesX: shape.exactAdvancesX,
    clusters: shape.clusters,
    // One primary span covers all glyphs by construction.
    fontSpans: Object.freeze(
      shape.glyphs.length === 0
        ? []
        : [
            Object.freeze({
              glyphStart: 0,
              glyphEnd: shape.glyphs.length,
              font,
              fallbackIndex: null,
            }),
          ]
    ),
    metrics: shape.metrics,
  });

/**
 * The complete run of w:t (CT_Text, ECMA-376 Part 1 §17.3.3.31) for each owned font file.
 *
 * Both maps are weak, so a run lives while its font file and its cached shape both live. The
 * key is the owned byte array, not the font object: one snapshot can resolve w:rFonts (CT_Fonts,
 * ECMA-376 Part 1 §17.3.2.26) to several font objects over the same bytes, in layout and again
 * in paint, and all of them get the same frozen run.
 */
export class FontBoundRuns {
  readonly #byFontBytes = new WeakMap<Uint8Array, WeakMap<FontFreeRun, ShapedRun>>();

  /** The frozen run of `shape` in `font`: the same object for each request that repeats both. */
  runFor(shape: FontFreeRun, font: ResolvedFont): ShapedRun {
    const bytes = trustedFontBytes(font);
    let runs = this.#byFontBytes.get(bytes);
    if (!runs) this.#byFontBytes.set(bytes, (runs = new WeakMap()));
    let run = runs.get(shape);
    if (!run) runs.set(shape, (run = withFont(shape, font)));
    return run;
  }
}
