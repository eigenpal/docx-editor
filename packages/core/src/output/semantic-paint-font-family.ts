// The CSS font-family stack of a painted run: its alias, the glyph fallback faces, its
// family, and the measurer's fallback stack, in the order layout measured them.
import { fallbackStackForFamily } from '../layout/canvas-measurer.ts';
import { fontFamilyStack } from '../layout/glyph-fallback-aliases.ts';
import { layoutShapingScriptOf } from '../layout/layout-run-shape.ts';
import type { ResolvedRunStyle } from '../layout/run-style.ts';

// Unicode-aware: `\w` is ASCII-only, so every CJK family name — 游ゴシック, 맑은 고딕 — failed
// validation and the run silently fell back to the inherited face, losing the typeface of an
// entire document. Comma and semicolon are part of one family name: the sink always writes
// the name as a double-quoted CSS string through the `fontFamily` style property, so neither
// can split the family list or end the declaration. Quote, backslash and control characters
// stay excluded, which is what keeps that quoted string unbreakable.
const FONT_NAME = /^[\p{L}\p{N}\p{M} \-.+_,;]{1,64}$/u;

/** The paint context fields the font stack reads. */
export interface PaintedFontContext {
  readonly fontAlias?: (family: string) => string | undefined;
  readonly serifHangulFace?: (family: string) => boolean;
  readonly defaultFontFamily?: string;
}

/**
 * The CSS font-family of a run that paints `text`, or null when the run has no valid family.
 * `text` gives the script of a run without a script item, as the shaper takes it.
 */
export function paintedFontFamily(
  style: ResolvedRunStyle,
  text: string,
  ctx: PaintedFontContext
): string | null {
  // Re-validated here even though the resolver already checked: this is the sink, and a
  // sink that trusts its caller is one refactor away from being the hole. A run with no
  // resolved family paints in the surface's default face — the face it was MEASURED in —
  // never in whatever font the page happens to inherit.
  const family =
    style.fontFamily && FONT_NAME.test(style.fontFamily)
      ? style.fontFamily
      : ctx.defaultFontFamily && FONT_NAME.test(ctx.defaultFontFamily)
        ? ctx.defaultFontFamily
        : null;
  if (!family) return null;
  // An alias names bytes the host registered for THIS document under a family a file
  // cannot collide with. It leads, with the declared family behind it: document text
  // gets the embedded glyphs while the page-global CSS font namespace keeps its own
  // meaning for the declared name. `FONT_NAME` gates the declared family; the alias is
  // engine-minted, never file-derived.
  const alias = ctx.fontAlias?.(family);
  // The measurer's fallback stack trails the family so an unresolvable name falls
  // back to the SAME face measurement fell back to — not to the inherited font.
  const stack = fallbackStackForFamily(family, undefined, ctx.serifHangulFace);
  return fontFamilyStack(ctx.fontAlias, alias, family, stack, layoutShapingScriptOf(style, text));
}
