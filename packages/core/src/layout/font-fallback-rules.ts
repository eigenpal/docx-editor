// Which face draws text when the face a document names is missing, or lacks a glyph.
//
// One set of rules for every renderer. The editor and each exporter read these tables, so a
// missing family, a missing glyph, and a missing symbol font select the same face and the same
// line box everywhere. Only the bytes come from different places: a browser host fetches them,
// a server reads them from disk. Nothing here fetches or reads a font.
//
// A run names its fonts in `w:rFonts` (`CT_Fonts`, ECMA-376 Part 1, 17.3.2.26). When an
// application cannot locate a named font, it finds an alternative: font substitution (17.8.2).
// The standard leaves the algorithm to the application, so every renderer here must use the
// same one, or one document wraps at different places in each.

import { LOCALIZED_EAST_ASIAN_FAMILIES } from '../store/package/default-font-faces.ts';
import type { FontRequest, FontSubstitution } from './font-resource.ts';
import {
  FONT_SUBSTITUTIONS,
  fontSubstitutionFor,
  keepsWidths,
  substituteFrom,
  substitutionLineBox,
  type FontSubstituteMatch,
} from './font-substitution-table.ts';

/**
 * Localized names that documents saved in a Chinese, Japanese, or Korean locale write for
 * common East Asian families, each mapped to the family's English name.
 */
export const LOCALIZED_FONT_FAMILIES = LOCALIZED_EAST_ASIAN_FAMILIES;

/** A line box as em ratios of the font size, as a substitution's `lineMetrics` carries it. */
export interface FallbackLineBox {
  readonly heightEm: number;
  readonly baselineEm: number;
}

/** The face that covers Chinese, Japanese, and Korean text when no other face does. */
export const CJK_FALLBACK_FAMILY = 'Noto Sans CJK JP';

/** The face that stands in for a missing symbol family. */
export const SYMBOL_STAND_IN_FAMILY = 'Noto Sans Symbols 2';

/** The metric-compatible Latin faces, by class. */
const SERIF_STAND_IN_FAMILY = 'Liberation Serif';
const SANS_STAND_IN_FAMILY = 'Liberation Sans';
const MONO_STAND_IN_FAMILY = 'Liberation Mono';

/**
 * The families whose faces draw a character that the run's own face lacks, in the order the
 * shaper tries them, small faces first.
 *
 * A host need not supply all of them: a family with no bytes is skipped. `Segoe UI Symbol`
 * heads the list as the symbol face that documents expect; where it is missing, its
 * stand-in draws the glyph and keeps its line box ({@link standInLineBox}).
 */
export const GLYPH_FALLBACK_FAMILIES: readonly string[] = Object.freeze([
  'Segoe UI Symbol',
  SYMBOL_STAND_IN_FAMILY,
  'Noto Sans Math',
  'Noto Sans Arabic',
  // Hebrew, and Latin, Greek or Cyrillic letters the faces above lack. A host without Times
  // New Roman resolves its metric-compatible substitute, whose Latin letters share its widths
  // but whose Hebrew runs about 12% wider, so Hebrew in that face can wrap earlier.
  'Times New Roman',
  // Installed East Asian faces first; the portable CJK face is the fallback.
  'SimSun',
  'Batang',
  CJK_FALLBACK_FAMILY,
  // Color first: a COLR face paints its layers. The monochrome face stays behind it for the
  // few symbols the color set leaves out.
  'Twemoji Mozilla',
  'Noto Emoji',
]);

/**
 * The text face of {@link GLYPH_FALLBACK_FAMILIES}. Latin, Greek, and Cyrillic text, combining
 * marks, typographic spaces, and text punctuation or signs that the run's own face lacks draw
 * in it, ahead of the symbol, math, and Arabic faces before it in the list.
 *
 * Those faces map many prose characters as well: Noto Sans Symbols 2 maps Basic Latin, Latin-1,
 * Latin Extended, curly quotes, dashes, ellipsis, and Euro (with 1.1 em digits and 0.17 em
 * single quotes), and Noto Sans Math maps Greek, Cyrillic, combining marks, and narrow spaces.
 * An embedded font subset (`w:embedTrueTypeFonts` with `w:saveSubsetFonts`) holds only the
 * characters that the document text uses, so list numbers and other text characters are often
 * missing from it. A missing text character belongs in a text face, not in a symbol or math face.
 */
export const TEXT_GLYPH_FALLBACK_FAMILY = 'Times New Roman';

/**
 * The characters that {@link TEXT_GLYPH_FALLBACK_FAMILY} draws first: printable Basic Latin and
 * Latin-1, Latin Extended, spacing modifiers, combining diacritical marks, Greek prose letters
 * (leaving mathematical Greek variants U+03D0-03FF to the math face), Cyrillic, typographic
 * spaces (excluding joiners and bidi controls U+200B-200F), dashes and curly quotes, ellipsis,
 * Euro, and plain trademark.
 */
export const TEXT_GLYPH_FALLBACK_RANGE =
  'U+20-7E, U+A0-3CF, U+400-52F, U+1E00-1FFF, U+2000-200A, U+2010, U+2013-2015, U+2018-2022, U+2026, U+202F, U+2039-203A, U+20AC, U+2122';

const TEXT_GLYPH_FALLBACK_CHARACTERS =
  /^[\u0020-\u007E\u00A0-\u03CF\u0400-\u052F\u1E00-\u1FFF\u2000-\u200A\u2010\u2013-\u2015\u2018-\u2022\u2026\u202F\u2039\u203A\u20AC\u2122]+$/u;
const TEXT_GLYPH_FALLBACK_CHARACTER =
  /[\u0020-\u007E\u00A0-\u03CF\u0400-\u052F\u1E00-\u1FFF\u2000-\u200A\u2010\u2013-\u2015\u2018-\u2022\u2026\u202F\u2039\u203A\u20AC\u2122]/u;

/** Whether every character of `text` is one that {@link TEXT_GLYPH_FALLBACK_FAMILY} draws first. */
export function takesTextGlyphFallbackFirst(text: string): boolean {
  return TEXT_GLYPH_FALLBACK_CHARACTERS.test(text);
}

const SYMBOL_GLYPH_FALLBACKS = GLYPH_FALLBACK_FAMILIES.slice(0, 2);
const TEXT_GLYPH_FALLBACKS = GLYPH_FALLBACK_FAMILIES.slice(0, 5);
const EAST_ASIAN_GLYPH_FALLBACKS = GLYPH_FALLBACK_FAMILIES.slice(0, 8);
// For w:t (CT_Text, ECMA-376 Part 1 §17.3.3.31), try the color face first.
// Only an uncovered cluster needs the second emoji download.
const COLOR_EMOJI_FALLBACKS = [...TEXT_GLYPH_FALLBACKS, 'Twemoji Mozilla'];
const EMOJI_GLYPH_FALLBACKS = [...TEXT_GLYPH_FALLBACKS, ...GLYPH_FALLBACK_FAMILIES.slice(8)];

/**
 * The first step for emoji presentation includes the text faces and Twemoji Mozilla.
 * Later steps can add Noto Emoji and the East Asian faces for uncovered characters.
 */
export const EMOJI_GLYPH_FALLBACK_FAMILIES: readonly string[] =
  Object.freeze(COLOR_EMOJI_FALLBACKS);

/**
 * {@link GLYPH_FALLBACK_FAMILIES} in the steps a host loads them on demand, by the kind of
 * character that is uncovered. Each step holds every earlier face of the list that can carry
 * that kind, so a character takes the same face as with the whole list. The East Asian faces
 * are large: only East Asian text, or a character that nothing else covers, asks for them.
 */
const GLYPH_FALLBACK_STEPS: readonly (readonly [RegExp, readonly (readonly string[])[]])[] = [
  [
    /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}|\p{Script=Bopomofo}|[\u3000-\u303F\uFF00-\uFFEF]/u,
    [EAST_ASIAN_GLYPH_FALLBACKS, GLYPH_FALLBACK_FAMILIES],
  ],
  // Emoji presentation takes a color face first, whatever the faces before it cover.
  [
    /\p{Emoji_Presentation}|\uFE0F/u,
    [COLOR_EMOJI_FALLBACKS, EMOJI_GLYPH_FALLBACKS, GLYPH_FALLBACK_FAMILIES],
  ],
  // Letters, marks, digits, and mathematics. The symbol, math, and Arabic faces map the Latin
  // digits and letters too, so the shaper and the painter take the text face first for those
  // ({@link TEXT_GLYPH_FALLBACK_FAMILY}).
  [
    /[\p{L}\p{M}\p{N}\p{Sm}]/u,
    [TEXT_GLYPH_FALLBACKS, EMOJI_GLYPH_FALLBACKS, GLYPH_FALLBACK_FAMILIES],
  ],
  // Latin punctuation and signs: the text face draws them first ({@link TEXT_GLYPH_FALLBACK_RANGE}),
  // so a host loads it with the symbol faces before it.
  [
    TEXT_GLYPH_FALLBACK_CHARACTER,
    [TEXT_GLYPH_FALLBACKS, EMOJI_GLYPH_FALLBACKS, GLYPH_FALLBACK_FAMILIES],
  ],
  [
    /[^]/u,
    [SYMBOL_GLYPH_FALLBACKS, TEXT_GLYPH_FALLBACKS, EMOJI_GLYPH_FALLBACKS, GLYPH_FALLBACK_FAMILIES],
  ],
];

/**
 * The glyph fallback families to hold for `characters` that no held face covers: the first
 * step for each character that `asked` does not name in full. A step that was asked for and
 * still leaves the character uncovered gives way to the next. Empty when every family was
 * asked for.
 */
export function glyphFallbackFamiliesFor(
  characters: string,
  asked: (family: string) => boolean
): readonly string[] {
  const wanted = new Set<string>();
  for (const character of new Set(characters)) {
    const steps = GLYPH_FALLBACK_STEPS.find(([kind]) => kind.test(character))?.[1] ?? [];
    const next = steps.find((families) => !families.every(asked));
    for (const family of next ?? []) wanted.add(family);
  }
  return GLYPH_FALLBACK_FAMILIES.filter((family) => wanted.has(family));
}

/** {@link GLYPH_FALLBACK_FAMILIES} as regular upright face requests. */
export const GLYPH_FALLBACK_FACES: readonly FontRequest[] = Object.freeze(
  GLYPH_FALLBACK_FAMILIES.map((family) =>
    Object.freeze({ family, weight: 400, style: 'normal' as const })
  )
);

/** East Asian families that the CJK fallback face stands in for, from the substitution table. */
export const CJK_SUBSTITUTED_FAMILIES: readonly string[] = Object.freeze(
  FONT_SUBSTITUTIONS.filter(
    (row) => substituteFrom(row, 'fallback')?.family === CJK_FALLBACK_FAMILY
  ).map((row) => row.family)
);

/**
 * Families whose text a fallback face can carry when the family itself is absent: the
 * `fallback` substitutes of the table, and each alias of a packaged family in that family's
 * packaged face. An alias is a metric match (Helvetica shares Arial's widths); the `fallback`
 * substitutes are coverage, not metrics.
 * A `Map`, not an object: the key is file-derived.
 */
const NAMED_SUBSTITUTES: ReadonlyMap<string, string> = new Map(
  FONT_SUBSTITUTIONS.flatMap((row) => {
    const named = substituteFrom(row, 'fallback');
    const own = substituteFrom(row, 'packaged');
    return [
      ...(named ? [[row.family, named.family] as const] : []),
      ...(own ? (row.aliases ?? []).map((alias) => [alias, own.family] as const) : []),
    ];
  })
);

/**
 * The packaged substitute of each family that has one, from the substitution table. A font
 * package substitutes these when the document names them exactly. Named through a style word
 * or a localized name, they resolve here instead.
 */
const METRIC_SUBSTITUTES: ReadonlyMap<string, string> = new Map(
  FONT_SUBSTITUTIONS.flatMap((row) => {
    const own = substituteFrom(row, 'packaged');
    return own ? [[row.family, own.family] as const] : [];
  })
);

/**
 * The document families that a packaged font set serves, and the faces it carries for them:
 * the packaged substitute of each table family, by its table name only. Aliases such as
 * Helvetica resolve through `NAMED_SUBSTITUTES` instead. The map holds `near-metric` rows too.
 */
export const PACKAGED_SUBSTITUTE_FAMILIES: ReadonlyMap<string, string> = METRIC_SUBSTITUTES;

/**
 * The fallback faces a host can carry under their own names: the targets of every rule in
 * this file. A byte reader for these families makes each rule here effective.
 */
export const FALLBACK_FACE_FAMILIES: readonly string[] = Object.freeze([
  SYMBOL_STAND_IN_FAMILY,
  'Noto Sans Math',
  'Noto Sans Arabic',
  'Twemoji Mozilla',
  'Noto Emoji',
  SANS_STAND_IN_FAMILY,
  SERIF_STAND_IN_FAMILY,
  MONO_STAND_IN_FAMILY,
  'Carlito',
  'Caladea',
]);

/**
 * The family a document names, read as a font name table reads it.
 *
 * A converter that writes face names for family names produces `Times New Roman Bold`, and a
 * document saved in a Chinese locale writes `宋体` for SimSun. Both name a face the rules know;
 * neither is a key in their tables. The style words fold into the request's weight and style,
 * and a localized name resolves to the English one. The face is still registered under the
 * name the document wrote, which is the name layout asks for.
 */
export function canonicalFontFamily(family: string): {
  readonly family: string;
  readonly bold: boolean;
  readonly italic: boolean;
} {
  // No regular expression: the name is file-derived and unbounded, and a lazy prefix against
  // a greedy run of spaces is quadratic in the spaces. A real face name is short; anything
  // much longer than the 31-character family limit of a font name table is left as it is.
  let base = family;
  let bold = false;
  let italic = false;
  if (family.length <= 128) {
    const lower = family.toLowerCase();
    for (const [suffix, flags] of [
      [' bold italic', [true, true]],
      [' bolditalic', [true, true]],
      [' bold', [true, false]],
      [' italic', [false, true]],
    ] as const) {
      if (!lower.endsWith(suffix) || lower.length === suffix.length) continue;
      base = family.slice(0, family.length - suffix.length).trimEnd();
      [bold, italic] = flags;
      break;
    }
  }
  return { family: LOCALIZED_EAST_ASIAN_FAMILIES.get(base) ?? base, bold, italic };
}

/**
 * The fallback family that carries the text of `family` by name, or undefined: a named
 * substitute for the name as written or in its canonical form, or the metric-compatible
 * substitute of a family that the document names through a style word or a localized name.
 */
export function namedSubstituteFamily(family: string): string | undefined {
  const canonical = canonicalFontFamily(family).family;
  const named = NAMED_SUBSTITUTES.get(canonical);
  if (named) return named;
  return canonical !== family ? METRIC_SUBSTITUTES.get(canonical) : undefined;
}

/**
 * Whether the packaged substitute of `family`, or of the family it is an alias of, keeps the
 * family's widths (`metric` or `near-metric` in the substitution table). Text in such a
 * substitute wraps where the family's own face wraps, so a host need not report it.
 */
export function hasMetricCompatibleSubstitute(family: string): boolean {
  const row = fontSubstitutionFor(canonicalFontFamily(family).family);
  return row !== undefined && keepsWidths(substituteFrom(row, 'packaged'));
}

/**
 * Whether a substitution from `family` to `target` uses a substitute of `similar` widths in
 * the substitution table: a face of the same design class whose widths are close but not the
 * same. Line breaks can move, so a renderer reports the family even though a font source
 * served it.
 */
export function isSimilarSubstitution(family: string, target: string): boolean {
  const row = fontSubstitutionFor(canonicalFontFamily(family).family);
  const folded = target.trim().toLowerCase();
  return (
    row?.substitutes.some(
      (substitute) => substitute.match === 'similar' && substitute.family.toLowerCase() === folded
    ) ?? false
  );
}

/**
 * The fallback face that stands in for a family nothing else resolved.
 *
 * A document that names a font the machine lacks still renders: in a face of the same class.
 * The class is read from the name, which is all a resolver sees: monospaced names to the
 * monospaced face, symbol names to the symbol face, serif names to the serif face, everything
 * else to the sans-serif face. The metrics are not the missing font's.
 *
 * A symbol name must not get a text face: `Segoe UI Symbol` heads the glyph fallback list, and
 * a sans-serif stand-in there would draw every Hebrew letter an Arabic face lacks, before the
 * Times New Roman entry was reached.
 */
export function genericStandInFamily(family: string): string {
  return classifiedStandInFamily(family) ?? SANS_STAND_IN_FAMILY;
}

/** A name with no class lets a document default take precedence over generic sans. */
export function classifiedStandInFamily(family: string): string | undefined {
  const name = canonicalFontFamily(family).family;
  if (/mono|courier|consol|menlo|typewriter|\bcode\b|fixed/i.test(name))
    return MONO_STAND_IN_FAMILY;
  if (/symbol/i.test(name)) return SYMBOL_STAND_IN_FAMILY;
  if (/sans/i.test(name)) return SANS_STAND_IN_FAMILY;
  if (
    /serif|roman|garamond|georgia|times|book|baskerville|cambria|minion|palatino|century|didot|caslon|constantia|sagona|lora|merriweather|playfair|charter|bodoni|perpetua|rockwell|goudy|bembo|sabon|antiqua/i.test(
      name
    )
  )
    return SERIF_STAND_IN_FAMILY;
  return undefined;
}

/**
 * The line box of any other missing symbol family that the symbol stand-in draws: the box of
 * the Symbol face, hhea ascender 2059 and descender 450 of a 2048-unit em, no line gap. The
 * missing face's own metrics are unknown, and the stand-in's 1.7 em line would make every
 * line with one `w:sym` character from such a family (`CT_Sym`, ECMA-376 Part 1, 17.3.3.30) a
 * third taller.
 */
const SYMBOL_STAND_IN_LINE_BOX: FallbackLineBox = Object.freeze({
  heightEm: 2509 / 2048,
  baselineEm: 2059 / 2048,
});

const BALLOT_BOX_METRICS = Object.freeze({
  codePoints: Object.freeze([0x2610, 0x2611, 0x2612]),
  unitsPerEm: 1000,
  nativeAdvance: 821,
  advance: Math.round((1764 / 2048) * 1000),
});

/**
 * ECMA-376 Part 1 §17.8.2 leaves substitution for w:rFonts (CT_Fonts,
 * §17.3.2.26) to the consumer. The first symbol face gives all three
 * ballot boxes in w:t (CT_Text, §17.3.3.31) the same 1764/2048 em.
 * Preserve that advance on its coverage fallback. A direct request for
 * the substitute keeps its own widths, as does a different font revision.
 * @internal
 */
export function standInCheckboxMetrics(substitution: FontSubstitution | null):
  | {
      readonly codePoints: readonly number[];
      readonly unitsPerEm: number;
      readonly nativeAdvance: number;
      readonly advance: number;
    }
  | undefined {
  return substitution?.match === 'coverage' &&
    substitution.lineMetrics &&
    substitution.requested.family === GLYPH_FALLBACK_FAMILIES[0] &&
    substitution.resolved.family === SYMBOL_STAND_IN_FAMILY
    ? BALLOT_BOX_METRICS
    : undefined;
}

/**
 * The line box that a stand-in keeps for the missing family `canonical` (see
 * {@link canonicalFontFamily}) drawn in `target`, or undefined when the box of the face that
 * draws it applies.
 */
export function standInLineBox(canonical: string, target: string): FallbackLineBox | undefined {
  // The table keeps the line box of a family whose stand-in has another one: Segoe UI Symbol,
  // whose symbols the symbol stand-in draws, and Garamond. Only rows with no named substitute
  // carry it here; a packaged substitute's box travels with its faces.
  const row = fontSubstitutionFor(canonical);
  const own = row && row.substitutes.length === 0 ? substitutionLineBox(row, 400) : undefined;
  return own ?? (target === SYMBOL_STAND_IN_FAMILY ? SYMBOL_STAND_IN_LINE_BOX : undefined);
}

/**
 * The families the generic stand-in must not touch: the ones the other rules answer for by
 * name, and the legacy symbol-encoded faces. A run in a symbol-encoded face draws private-use
 * code points that only those faces carry; a text face standing in has no glyph for them,
 * where the glyph fallback path maps them to their Unicode twins in a symbol face.
 */
const RULED_FAMILIES: ReadonlySet<string> = new Set([
  ...FALLBACK_FACE_FAMILIES,
  CJK_FALLBACK_FAMILY,
  ...NAMED_SUBSTITUTES.keys(),
  ...METRIC_SUBSTITUTES.keys(),
  ...METRIC_SUBSTITUTES.values(),
  'Symbol',
  'Wingdings',
  'Wingdings 2',
  'Wingdings 3',
  'Webdings',
  'MT Extra',
]);

/** The CJK fallback face and the families planned onto it. A document can name either. */
const CJK_RULED_FAMILIES: ReadonlySet<string> = new Set([
  CJK_FALLBACK_FAMILY,
  ...CJK_SUBSTITUTED_FAMILIES,
]);

/** Whether another rule answers for the canonical family, so the generic stand-in must not. */
export function isRuledFontFamily(canonical: string): boolean {
  return RULED_FAMILIES.has(canonical);
}

/** Whether the canonical family is the CJK fallback face or a family planned onto it. */
export function isCjkRuledFontFamily(canonical: string): boolean {
  return CJK_RULED_FAMILIES.has(canonical);
}

/**
 * How closely the fallback face `target` keeps the widths of `family`: the substitution
 * table's `match` for that pair, `metric` for the family itself, and `coverage` for any other
 * face, such as a class stand-in. The engine states it on every fallback substitution it makes,
 * so a renderer never guesses from names ({@link reportsSubstitution}).
 */
export function fallbackMatch(family: string, target: string): FontSubstituteMatch {
  const canonical = canonicalFontFamily(family).family;
  const folded = target.trim().toLowerCase();
  if (canonical.toLowerCase() === folded || family.trim().toLowerCase() === folded) return 'metric';
  const listed = fontSubstitutionFor(canonical)?.substitutes.find(
    (substitute) => substitute.family.toLowerCase() === folded
  );
  return listed?.match ?? 'coverage';
}

/** {@link fallbackMatch} as a field to spread: omitted for `metric`, the default. */
export function fallbackMatchField(
  family: string,
  target: string
): { readonly match?: Exclude<FontSubstituteMatch, 'metric'> } {
  const match = fallbackMatch(family, target);
  return match === 'metric' ? {} : { match };
}

/** The script and symbol fallback faces, case-folded: each covers glyphs, not a text design. */
const SCRIPT_FALLBACK_FACES: ReadonlySet<string> = new Set(
  [
    CJK_FALLBACK_FAMILY,
    SYMBOL_STAND_IN_FAMILY,
    'Noto Sans Math',
    'Noto Sans Arabic',
    'Twemoji Mozilla',
    'Noto Emoji',
  ].map((family) => family.toLowerCase())
);

/**
 * Whether `target` is a script or symbol fallback face: the CJK face, the mathematics face, or
 * a symbol, Arabic, or emoji face. A family drawn in one is reported like any other face of
 * other widths, but a strict export accepts it: no text face could do better without the
 * original font.
 */
export function isScriptFallbackFace(target: string): boolean {
  return SCRIPT_FALLBACK_FACES.has(target.trim().toLowerCase());
}

/**
 * Whether a renderer reports `family` drawn in `sourceFamily`: its lines can break at other
 * places than in the original font. One rule for every renderer:
 *   - the editor's font notice: `admittedDocumentSubstitutions` in
 *     `layout/document-font-substitution.ts`, and `editor/shared-fallback-fonts.ts`;
 *   - export coverage: the `standIns` loop in `export/document-export-shaping.ts`;
 *   - the export reports: `fontSubstitutionNotice` in `export/font-report-text.ts`, which PDF
 *     (`font-diagnostics.ts`) and Markdown conversion call;
 *   - the `reportsStandIn` option that PDF and Markdown conversion pass to the export.
 * A script fallback face is a separate check, {@link isScriptFallbackFace}, that each caller
 * applies itself.
 *
 * A stated `match` decides: `similar` and `coverage` are reported, `metric` and `near-metric`
 * are not. The engine states one on each fallback face it adds ({@link fallbackMatch}). A
 * font source's substitution without one keeps the widths, as `FontSourceSubstitution`
 * states, unless the substitution table lists the pair as `similar`.
 */
export function reportsSubstitution(
  family: string,
  sourceFamily: string,
  match?: FontSubstituteMatch
): boolean {
  if (family.trim().toLowerCase() === sourceFamily.trim().toLowerCase()) return false;
  if (match !== undefined) return match === 'similar' || match === 'coverage';
  return isSimilarSubstitution(family, sourceFamily);
}

/**
 * Whether `family` resolved through the generic stand-in rather than a metric-compatible
 * plan: a substitution whose family no rule answers for, a substitute of only similar widths
 * ({@link isSimilarSubstitution}), or a CJK family in its stand-in rather than the CJK face.
 * A renderer reports these, since the page carries the text in another font's metrics.
 */
export function isGenericStandIn(family: string, sourceFamily: string): boolean {
  if (family === sourceFamily) return false;
  if (isSimilarSubstitution(family, sourceFamily)) return true;
  const canonical = canonicalFontFamily(family).family;
  if (isCjkRuledFontFamily(canonical)) return sourceFamily === genericStandInFamily(family);
  return !isRuledFontFamily(canonical);
}
