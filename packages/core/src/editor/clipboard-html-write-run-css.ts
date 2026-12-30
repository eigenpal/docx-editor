// The inline CSS of one run in the interop HTML (`clipboard-html-write.ts`), from the cascade of
// its run properties (`w:rPr`, CT_RPr, ECMA-376 Part 1 §17.3.2.28).

import { readHalfPointMeasure } from '../store/units.ts';
import { clipboardLanguageTag } from './clipboard-html-language.ts';
import {
  DESKTOP_HIGHLIGHT_COLORS,
  desktopFontFamilyCss,
  desktopFontName,
  desktopUnderlineCss,
} from './clipboard-html-desktop-elements.ts';
import {
  foldAttribute,
  lastProperty,
  runBooleanOn,
  runToggleOn,
  toggleOn,
  type RunPropertyLayers,
} from './clipboard-html-write-cascade.ts';
import {
  cssHexColor,
  cssShading,
  parseTwipsValue,
  wmlChild,
  wmlVal,
  type RunTags,
} from './clipboard-html-write-tree.ts';

/** The rules of a run by part, so that a symbol can change its font, size, and letter case. */
export interface RunFace {
  /** The font name as the CSS writes it, or null when the run names none. */
  readonly family: string | null;
  readonly sizePt: number | null;
  /** The rules other than the font, the size, and the letter case. */
  readonly rules: readonly string[];
  /** `w:caps` (CT_OnOff, §17.3.2.5) and `w:smallCaps` (CT_OnOff, §17.3.2.33). */
  readonly letterCase: readonly string[];
  /** In place of {@link letterCase}, for a character that keeps its case. */
  readonly ownCase: readonly string[];
}

export interface RunCss extends RunTags {
  readonly css: string;
  readonly face: RunFace;
  readonly vanish: boolean;
}

/** A run that states no formatting. */
export const PLAIN_RUN_CSS: RunCss = Object.freeze({
  css: '',
  face: { family: null, sizePt: null, rules: [], letterCase: [], ownCase: [] },
  vanish: false,
  vertAlign: null,
  lang: null,
  rtl: false,
});

const HIDDEN_RUN_CSS: RunCss = Object.freeze({ ...PLAIN_RUN_CSS, vanish: true });

/** The CSS of `face` with this font, size, and letter case. */
export function runFaceCss(
  face: RunFace,
  family: string | null,
  sizePt: number | null,
  letterCase: readonly string[]
): string {
  return [
    ...(family === null ? [] : [`font-family:${desktopFontFamilyCss(family)}`]),
    ...(sizePt === null ? [] : [`font-size:${sizePt}pt`]),
    ...face.rules,
    ...letterCase,
  ].join(';');
}

function scriptToggleOn(
  layers: RunPropertyLayers,
  rtl: boolean,
  latinName: string,
  complexName: string
): boolean {
  const hasComplex =
    (layers.direct !== null && wmlChild(layers.direct, complexName) !== null) ||
    lastProperty(layers.defaults, complexName) !== null ||
    lastProperty(layers.tableLevel, complexName) !== null ||
    lastProperty(layers.paragraphLevel, complexName) !== null ||
    lastProperty(layers.characterLevel, complexName) !== null;
  const name = rtl && hasComplex ? complexName : latinName;
  return runToggleOn(layers, name);
}

export function runCssOf(layers: RunPropertyLayers): RunCss {
  const sources = layers.all;
  if (runToggleOn(layers, 'vanish')) {
    return HIDDEN_RUN_CSS;
  }
  const rules: string[] = [];

  const rtl = toggleOn(sources, 'rtl');
  const font =
    (rtl ? foldAttribute(sources, 'rFonts', 'cs') : undefined) ??
    foldAttribute(sources, 'rFonts', 'ascii') ??
    foldAttribute(sources, 'rFonts', 'hAnsi') ??
    foldAttribute(sources, 'rFonts', 'eastAsia') ??
    (!rtl ? foldAttribute(sources, 'rFonts', 'cs') : undefined);
  const family = font === undefined ? null : desktopFontName(font);
  // Half-points, or a universal measure (`ST_HpsMeasure`, ECMA-376 Part 1, 17.18.42).
  const sz = readHalfPointMeasure(
    (rtl ? foldAttribute(sources, 'szCs', 'val') : undefined) ??
      foldAttribute(sources, 'sz', 'val') ??
      (!rtl ? foldAttribute(sources, 'szCs', 'val') : undefined)
  );
  const sizePt = sz !== null && sz > 0 ? Math.round((sz / 2) * 100) / 100 : null;
  // An OFF that overrides a style must be EXPLICIT in the CSS: the emitted
  // paragraph class maps back to w:pStyle on paste, and a silent off would let
  // the style re-bold what the author deliberately un-bolded.
  const styleLayers: RunPropertyLayers = { ...layers, direct: null };
  const styleSources = layers.direct ? sources.slice(0, -1) : sources;
  if (scriptToggleOn(layers, rtl, 'b', 'bCs')) rules.push('font-weight:bold');
  else if (scriptToggleOn(styleLayers, rtl, 'b', 'bCs')) rules.push('font-weight:normal');
  if (scriptToggleOn(layers, rtl, 'i', 'iCs')) rules.push('font-style:italic');
  else if (scriptToggleOn(styleLayers, rtl, 'i', 'iCs')) rules.push('font-style:normal');

  const decorations: string[] = [];
  const underline = lastProperty(sources, 'u');
  const underlineOn = underline !== null && wmlVal(underline) !== 'none';
  if (underlineOn) decorations.push('underline');
  // `w:dstrike` is NOT a §17.7.3 toggle: two style levels both set must never XOR off.
  const doubleStrike = runBooleanOn(layers, 'dstrike');
  if (runToggleOn(layers, 'strike') || doubleStrike) decorations.push('line-through');
  if (decorations.length > 0) {
    rules.push(`text-decoration:${decorations.join(' ')}`);
  } else {
    const styleU = lastProperty(styleSources, 'u');
    if (
      (styleU !== null && wmlVal(styleU) !== 'none') ||
      runToggleOn(styleLayers, 'strike') ||
      runBooleanOn(styleLayers, 'dstrike')
    ) {
      rules.push('text-decoration:none');
    }
  }
  // A `w:u w:val="none"` must not emit decoration styling, and the double-strike
  // marker only travels when no underline claims text-decoration-style.
  if (underlineOn) rules.push(...desktopUnderlineCss(underline));
  if (doubleStrike && !underlineOn) rules.push('text-decoration-style:double');

  const color = cssHexColor(foldAttribute(sources, 'color', 'val'));
  if (color) rules.push(`color:${color}`);
  const spacing = parseTwipsValue(foldAttribute(sources, 'spacing', 'val'));
  if (spacing !== null) rules.push(`letter-spacing:${Math.round((spacing / 20) * 100) / 100}pt`);

  // Highlight wins over shading when both are present.
  const highlightVal = wmlVal(lastProperty(sources, 'highlight'));
  const highlight =
    highlightVal !== undefined && Object.hasOwn(DESKTOP_HIGHLIGHT_COLORS, highlightVal)
      ? DESKTOP_HIGHLIGHT_COLORS[highlightVal]
      : undefined;
  const shdFill = cssShading(lastProperty(sources, 'shd'));
  if (highlight) {
    // The mso declaration lets a reader reconstruct w:highlight instead of shading.
    rules.push(`background-color:${highlight}`, `mso-highlight:${highlightVal}`);
  } else if (shdFill) {
    rules.push(`background-color:${shdFill}`);
  }

  // The letter case rules and, beside them, the same rules for a character that keeps its case.
  const letterCase: string[] = [];
  const ownCase: string[] = [];
  const styleCaps = runToggleOn(styleLayers, 'caps');
  if (runToggleOn(layers, 'caps')) letterCase.push('text-transform:uppercase');
  else if (styleCaps) letterCase.push('text-transform:none');
  if (styleCaps) ownCase.push('text-transform:none');
  const styleSmallCaps = runToggleOn(styleLayers, 'smallCaps');
  if (runToggleOn(layers, 'smallCaps')) letterCase.push('font-variant:small-caps');
  else if (styleSmallCaps) letterCase.push('font-variant:normal');
  if (styleSmallCaps) ownCase.push('font-variant:normal');

  const vertAlignVal = wmlVal(lastProperty(sources, 'vertAlign'));
  const vertAlign =
    vertAlignVal === 'superscript' || vertAlignVal === 'subscript' ? vertAlignVal : null;
  // An RTL run's language is the BIDI one; `w:val` names the Latin language. The
  // read lane routes the tag back into the right w:lang SLOT (bidi for rtl runs,
  // eastAsia for CJK tags), so the round trip never overwrites w:val with it.
  const lang = clipboardLanguageTag(
    (rtl ? foldAttribute(sources, 'lang', 'bidi') : undefined) ??
      foldAttribute(sources, 'lang', 'val') ??
      foldAttribute(sources, 'lang', 'bidi') ??
      foldAttribute(sources, 'lang', 'eastAsia')
  );

  const face: RunFace = { family, sizePt, rules, letterCase, ownCase };
  const css = runFaceCss(face, family, sizePt, letterCase);
  return { css, face, vanish: false, vertAlign, lang, rtl };
}
