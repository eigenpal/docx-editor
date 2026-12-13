import { hasSymbolPua } from '../store/package/symbol-encoding.ts';
import type { ShapedRun } from './shaped-run.ts';

// Symbol-font encoding lives in the store, so text reads can show a symbol's glyph too.
export * from '../store/package/symbol-encoding.ts';

// A legacy symbol byte in w:t (CT_Text, ECMA-376 Part 1 §17.3.3.31) or w:sym
// (CT_Sym, §17.3.3.30) is specific to its face. After font selection (w:rFonts,
// CT_Fonts, §17.3.2.26), keep that face's missing-glyph advance for a symbol
// with no replacement. Other missing characters still need host measurements.
export function needsHostAdvances(run: ShapedRun): boolean {
  return run.glyphs.some(
    (glyph) =>
      glyph.id === 0 && !(glyph.advanceX > 0 && hasSymbolPua(run.text.charAt(glyph.cluster)))
  );
}
