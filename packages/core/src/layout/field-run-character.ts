import type { OoxmlNode, OoxmlProperty } from '@docx-editor.dev/core/store';
import { isRubyElement } from '../store/package/ruby-text.ts';
import { isSymbolRunChild, symbolGlyphOf, symbolRunStyle } from './symbol-run.ts';
import { projectRuby } from './ruby-projection.ts';
import type { RunPropertyCascader } from './field-run-text.ts';
import type { ResolvedRunStyle, ThemeFonts } from './run-style.ts';

/** A projected character owns one position, even when it paints several glyphs. */
export function isRunCharacter(node: OoxmlNode) {
  return isSymbolRunChild(node) || isRubyElement(node);
}

export function projectRunCharacter(
  node: OoxmlNode,
  props: readonly OoxmlProperty[],
  style: ResolvedRunStyle,
  cascade: RunPropertyCascader | undefined,
  themeFonts?: ThemeFonts
) {
  if (isRubyElement(node)) {
    const ruby = projectRuby(node, props, style, cascade, themeFonts);
    return ruby ? { text: ruby.text, props, style, extras: { ruby } } : null;
  }
  const glyph = symbolGlyphOf(node);
  return glyph
    ? { text: glyph.text, ...symbolRunStyle(props, glyph, themeFonts), extras: undefined }
    : null;
}

// An atomic field result has a single style. Retain the visible base and any
// symbol with a Unicode equivalent, with no second copy of the guide text.
export function fieldCharacterText(
  node: OoxmlNode,
  props: readonly OoxmlProperty[],
  style: ResolvedRunStyle,
  cascade: RunPropertyCascader | undefined,
  themeFonts?: ThemeFonts
) {
  if (isRubyElement(node)) return projectRuby(node, props, style, cascade, themeFonts)?.text;
  const glyph = symbolGlyphOf(node);
  return glyph?.unicode ? glyph.text : undefined;
}
