// GENERATED from packages/core/src/layout/font-substitution-table.ts by scripts/substitution-sync.ts — do not edit.
// Edit the table in core, then run `bun run substitutions:sync` in packages/fonts.

// The one table of font substitutes: which face draws text when a document names a font that
// the host does not have.
//
// A run names its fonts in `w:rFonts` (`CT_Fonts`, ECMA-376 Part 1, 17.3.2.26). When an
// application cannot locate a named font it finds an alternative, which the standard calls
// font substitution (17.8.2) and leaves to the application. Every renderer here must make the
// same choice, or one document wraps at different places in each. So the editor's fallback
// rules (`font-fallback-rules.ts`), the packaged substitutes and the Google catalog
// substitutes of `@docx-editor.dev/fonts`, and the PDF export all read their substitutes from
// this table. Add a substitute here, never in one of those lists.
//
// `@docx-editor.dev/fonts` imports no other package, so it reads a generated copy of this file.
// After an edit, run `bun run substitutions:sync` in packages/fonts. It rewrites the copy, the
// tables in packages/fonts/README.md, docs/site/content/guides/font-resolution.mdx, and
// docs/site/content/recipes/configure-fonts.mdx (then run `node scripts/sync-agent-docs.mjs`).
// `packages/fonts/src/__tests__/substitution-table.test.ts` fails until they are current, and
// `layout/__tests__/font-substitution-table.test.ts` pins the packaged rows: update its list
// when you add one. The file must import nothing, for the same reason.
//
// WHAT A ROW SAYS. `match` states how closely a substitute keeps the advance widths of the
// family it stands in for, because the widths decide where lines and pages break:
//
//   - `metric`: the same advance width for every character the substitute covers. Text wraps
//     where it wraps in the original face.
//   - `near-metric`: text widths within 1% of the original. Lines can still break differently.
//   - `similar`: a face of the same design class with closer widths than the generic
//     fallback face, but not the same widths. The font notice reports it.
//   - `coverage`: a face that draws the characters. Its widths differ, and the notice reports it.
//
// WHERE THE PAIRS COME FROM. A `metric` pair is one that the substitute's designers made to
// the original's widths and that the font configuration of Linux distributions lists as a
// metric alias (fontconfig `conf.d/30-metric-aliases.conf`). Each pair is also checked against
// the advance widths of the original face: `bun run --filter '@docx-editor.dev/fonts'
// width:check` gates the packaged faces, and the measured text-width ratio is recorded next to
// each `similar` row. Measure a new candidate with the same method before you add it; no
// script measures a Google candidate against an original face. Nothing here contains font
// data, only names and numbers.
//
// WHERE A SOURCE APPLIES. A `packaged` substitute reaches every host. A `google` substitute
// reaches only a host that configures `googleFonts()`: PDF export makes no network requests by
// default, so it draws such a family in its `fallback` substitute or a class face, and reports
// it. A `fallback` substitute is the engine's own choice when no source supplies a face.
//
// A `Map` lookup builds from these rows: the key is file-derived, and a plain object would
// answer for `constructor` or `__proto__`.

/**
 * How closely a substitute face keeps the advance widths of the font it stands in for. The
 * widths decide where lines and pages break.
 *
 * - `metric`: the same advance widths. Lines break where they break in the original font.
 * - `near-metric`: text widths within 1% of the original.
 * - `similar`: a face of the same design class with close, but not the same, widths.
 * - `coverage`: a face that draws the characters, with other widths.
 *
 * @public
 */
export type FontSubstituteMatch = 'metric' | 'near-metric' | 'similar' | 'coverage';

/**
 * Where the bytes of a substitute come from.
 *
 * - `packaged`: a face that `@docx-editor.dev/fonts` ships, served by `packagedFonts()` and
 *   read from disk by the PDF export.
 * - `google`: a face of the pinned Google Fonts catalog, served by `googleFonts()`.
 * - `fallback`: the face that the editor's fallback rules draw the family in when no font
 *   source supplies it.
 *
 * @public
 */
export type FontSubstituteSource = 'packaged' | 'google' | 'fallback';

/**
 * One face that can draw a family's text.
 *
 * @public
 */
export interface FontSubstitute {
  /** The family name of the substitute face. */
  readonly family: string;
  /** Where the substitute's bytes come from. */
  readonly source: FontSubstituteSource;
  /** How closely the substitute keeps the widths of the family it stands in for. */
  readonly match: FontSubstituteMatch;
  /** The substitute has no italic faces. Italic text uses its upright faces, slanted. */
  readonly uprightOnly?: true;
}

/**
 * A line box as em ratios of the font size.
 *
 * @public
 */
export interface FontSubstitutionLineBox {
  /** The line height, from the top of the line to its bottom. */
  readonly heightEm: number;
  /** The distance from the top of the line to the baseline. */
  readonly baselineEm: number;
}

/**
 * What the table records for one family that documents name.
 *
 * @public
 */
export interface FontSubstitutionRule {
  /** The family name a document writes, in its canonical English spelling. */
  readonly family: string;
  /**
   * Other family names with the same advance widths, served by the same substitutes. Helvetica
   * and Arial share every advance width.
   */
  readonly aliases?: readonly string[];
  /** The faces that can draw the family, best first. Empty when only the line box is known. */
  readonly substitutes: readonly FontSubstitute[];
  /**
   * The line box of the ORIGINAL family, when a substitute has another one. Keyed by weight,
   * because a family's ascent can move with weight; bold reads the regular entry when its own
   * is absent. Slant does not move it.
   */
  readonly lineBox?: {
    readonly 400: FontSubstitutionLineBox;
    readonly 700?: FontSubstitutionLineBox;
  };
  /**
   * The OS/2 average character width of the original faces, in 2048ths of an em, for
   * [regular, bold, italic, bold italic]. A substitute keeps glyph advances but not this
   * average, and the automatic gap between East Asian and Latin text derives from it.
   */
  readonly averageWidths?: readonly [number, number, number, number];
}

const packaged = (family: string, match: FontSubstituteMatch = 'metric'): FontSubstitute => ({
  family,
  source: 'packaged',
  match,
});
const google = (family: string, match: FontSubstituteMatch = 'metric'): FontSubstitute => ({
  family,
  source: 'google',
  match,
});
const fallback = (family: string, match: FontSubstituteMatch = 'coverage'): FontSubstitute => ({
  family,
  source: 'fallback',
  match,
});

/**
 * The face that covers Chinese, Japanese, and Korean text when no other face does. It must equal
 * `CJK_FALLBACK_FAMILY` in `font-fallback-rules.ts` (a test checks it): this file imports nothing.
 */
const CJK_FALLBACK = 'Noto Sans CJK JP';

/** East Asian families: their regional Google face, then the portable CJK face. */
const eastAsian = (regional: string, families: readonly string[]): FontSubstitutionRule[] =>
  families.map((family) => ({
    family,
    substitutes: [google(regional, 'coverage'), fallback(CJK_FALLBACK)],
  }));
const eastAsianGoogleOnly = (
  regional: string,
  families: readonly string[]
): FontSubstitutionRule[] =>
  families.map((family) => ({ family, substitutes: [google(regional, 'coverage')] }));

/**
 * Every family that the editor, the font packages, and the PDF export substitute for, with the
 * faces that stand in for it.
 *
 * @public
 */
export const FONT_SUBSTITUTIONS: readonly FontSubstitutionRule[] = deepFreeze([
  {
    family: 'Calibri',
    // Carlito: Google ChromeOS core font, designed to Calibri's widths.
    substitutes: [packaged('Carlito'), google('Carlito')],
    averageWidths: [1067, 1098, 1067, 1099],
  },
  {
    family: 'Cambria',
    // Caladea 1.002 keeps Cambria's widths and line height. Later releases, including the
    // Google catalog build, change both, so Caladea has no Google row.
    substitutes: [packaged('Caladea')],
    averageWidths: [1260, 1228, 1111, 1198],
  },
  {
    family: 'Times New Roman',
    substitutes: [packaged('Liberation Serif'), google('Tinos')],
    averageWidths: [821, 874, 823, 844],
  },
  {
    family: 'Arial',
    aliases: ['Helvetica'],
    // Arimo: ChromeOS core font. The catalog pins the last hinted static build (1.23).
    substitutes: [packaged('Liberation Sans'), google('Arimo')],
    averageWidths: [904, 980, 904, 980],
  },
  {
    family: 'Courier New',
    substitutes: [packaged('Liberation Mono'), google('Cousine')],
    averageWidths: [1229, 1229, 1229, 1229],
  },
  {
    family: 'Century Gothic',
    // TeX Gyre Adventor follows the URW Gothic widths; text lands within 1% of Century Gothic.
    substitutes: [packaged('TeX Gyre Adventor', 'near-metric')],
    // Century Gothic's own hhea over 2048 units per em: regular and italic ascender 1989,
    // descender -451; bold and bold italic ascender 2032, descender -451; no line gap.
    // Adventor's own hhea is taller, so a line would paginate about 3% short.
    lineBox: {
      400: { heightEm: 2440 / 2048, baselineEm: 1989 / 2048 },
      700: { heightEm: 2483 / 2048, baselineEm: 2032 / 2048 },
    },
    averageWidths: [995, 994, 995, 994],
  },
  {
    family: 'Segoe UI',
    // Selawik carries Segoe UI's advance widths. Its own hhea is 1.2 em; Segoe UI's line is
    // ascender 2210, descender -514, no line gap, over 2048 units per em.
    substitutes: [{ ...packaged('Selawik'), uprightOnly: true }],
    lineBox: { 400: { heightEm: 2724 / 2048, baselineEm: 2210 / 2048 } },
  },
  // Gelasio: designed to Georgia's widths in all four styles. The catalog pins the last
  // static build (1.007).
  { family: 'Georgia', substitutes: [google('Gelasio'), fallback('Liberation Serif')] },
  // Monospaced faces keep one advance for every character, so a face of nearly the same
  // advance keeps nearly the same lines. Anonymous Pro is 0.7% narrower than Consolas, and
  // Cousine is 0.4% narrower than Lucida Console.
  { family: 'Consolas', substitutes: [google('Anonymous Pro', 'near-metric')] },
  { family: 'Lucida Console', substitutes: [google('Cousine', 'near-metric')] },
  // Faces of similar widths, measured against the original faces in each style they have:
  // text width ratio, substitute to original. Each is closer than the generic stand-in.
  //   Calibri Light  Carlito   1.011 regular, 1.013 italic (Liberation Sans 1.101, 1.112)
  //   Corbel         Carlito   0.97-1.02 (Liberation Sans 1.08-1.14). Carlito carries Lato's
  //                            design, which font lists suggest for Corbel, at closer widths.
  //   Constantia     PT Serif  0.98-1.03 (Liberation Serif 0.89-0.96)
  {
    family: 'Calibri Light',
    substitutes: [google('Carlito', 'similar'), fallback('Carlito', 'similar')],
    // Calibri Light has no bold face; a synthesized bold keeps the regular face width.
    averageWidths: [1065, 1065, 1067, 1067],
  },
  {
    family: 'Corbel',
    substitutes: [google('Carlito', 'similar'), fallback('Carlito', 'similar')],
  },
  { family: 'Constantia', substitutes: [google('PT Serif', 'similar')] },
  { family: 'Verdana', substitutes: [fallback('Liberation Sans')] },
  { family: 'Cambria Math', substitutes: [fallback('Noto Sans Math')] },
  // Windows and Office Arabic families: draw in the packaged Arabic fallback face instead of a
  // Latin stand-in with per-glyph fallback.
  ...[
    'Traditional Arabic',
    'Simplified Arabic',
    'Arabic Typesetting',
    'Sakkal Majalla',
    'Andalus',
  ].map((family) => ({ family, substitutes: [fallback('Noto Sans Arabic')] })),
  ...eastAsian('Noto Sans JP', ['MS Gothic', 'MS PGothic', 'MS UI Gothic', 'MS Mincho']),
  ...eastAsian('Noto Sans JP', ['MS PMincho', 'Meiryo', 'Yu Gothic', 'Yu Mincho']),
  ...eastAsian('Noto Sans SC', ['SimSun', 'NSimSun', 'SimHei', 'FangSong', 'KaiTi']),
  ...eastAsian('Noto Sans SC', ['DengXian', 'Microsoft YaHei']),
  ...eastAsian('Noto Sans TC', ['Microsoft JhengHei', 'MingLiU', 'PMingLiU']),
  ...eastAsian('Noto Sans KR', ['Batang', 'Gulim', 'Dotum', 'Malgun Gothic']),
  // East Asian families that only the regional Google faces answer for. Without them, the
  // generic stand-in draws their Latin text and the glyph fallback list their East Asian text.
  ...eastAsianGoogleOnly('Noto Sans JP', ['Meiryo UI', 'Yu Gothic UI']),
  ...eastAsianGoogleOnly('Noto Sans TC', ['DFKai-SB']),
  ...eastAsianGoogleOnly('Noto Sans KR', ['BatangChe', 'GulimChe', 'DotumChe', 'Gungsuh']),
  // Families with no named substitute: the generic stand-in of their class draws them. The
  // table keeps what that face does not carry.
  {
    family: 'Garamond',
    // hhea ascender 1765, descender 539, no line gap: the box the measurers record for the
    // family in `authored-line-boxes.ts`, so every renderer breaks lines alike.
    substitutes: [],
    lineBox: { 400: { heightEm: 2304 / 2048, baselineEm: 1765 / 2048 } },
  },
  {
    family: 'Segoe UI Symbol',
    // Symbols that the text faces lack draw in Segoe UI Symbol, at the head of the glyph
    // fallback list. Its line is 1.33 em (hhea ascender 2210, descender 514, no line gap),
    // where the symbol stand-in is 1.7 em: a missing ballot box would make its line a third
    // taller.
    substitutes: [],
    lineBox: { 400: { heightEm: 2724 / 2048, baselineEm: 2210 / 2048 } },
  },
  // Century has no bold or italic face; a synthesized style keeps the regular face width.
  { family: 'Aptos', substitutes: [], averageWidths: [1148, 1202, 1150, 1204] },
  { family: 'Century', substitutes: [], averageWidths: [951, 951, 951, 951] },
]);

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/** Every row by each name it answers to, case-folded. */
const ROWS_BY_NAME: ReadonlyMap<string, FontSubstitutionRule> = new Map(
  FONT_SUBSTITUTIONS.flatMap((row) =>
    [row.family, ...(row.aliases ?? [])].map((name) => [name.toLowerCase(), row] as const)
  )
);

/**
 * The table row for a family name, matched case-insensitively against the family and its
 * aliases, or undefined.
 *
 * @public
 */
export function fontSubstitutionFor(family: string): FontSubstitutionRule | undefined {
  return ROWS_BY_NAME.get(family.trim().toLowerCase());
}

/** The first substitute of `row` from `source`, or undefined. */
export function substituteFrom(
  row: FontSubstitutionRule,
  source: FontSubstituteSource
): FontSubstitute | undefined {
  return row.substitutes.find((substitute) => substitute.source === source);
}

/** Whether a substitute keeps the widths closely enough that the notice need not report it. */
export const keepsWidths = (substitute: FontSubstitute | undefined): boolean =>
  substitute?.match === 'metric' || substitute?.match === 'near-metric';

/** The line box of one face of `row`; bold falls back to regular when unstated. */
export function substitutionLineBox(
  row: FontSubstitutionRule,
  weight: number
): FontSubstitutionLineBox | undefined {
  if (!row.lineBox) return undefined;
  return weight >= 700 ? (row.lineBox[700] ?? row.lineBox[400]) : row.lineBox[400];
}
