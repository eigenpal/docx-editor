// Which packaged face stands in for which DOCX family, and how each one is named on disk.
//
// The pairs and their line boxes come from core's substitution table
// (`packages/core/src/layout/font-substitution-table.ts`), the one list that the editor, this
// package, and the PDF export read. This file adds only the asset file names.
//
// This lives apart from `index.ts` so the CI width-fidelity gate can IMPORT the plans
// rather than restate their numbers. A gate that repeats a `lineMetrics` literal asserts
// that its own literal round-trips; only reading the shipped plan can catch a wrong one.

// The package's copy of core's substitution table, kept equal by `substitutions:sync`, so
// the published package imports no other package.
import {
  FONT_SUBSTITUTIONS,
  type FontSubstituteMatch,
} from './font-substitution-table.generated.ts';

/** The common DOCX families this package can stand in for. */
export type DefaultFontFamily =
  | 'Calibri'
  | 'Cambria'
  | 'Times New Roman'
  | 'Arial'
  | 'Courier New'
  | 'Century Gothic'
  | 'Segoe UI';

/** A line box as em ratios, matching the editor contract's `lineMetrics`. */
export interface LineBox {
  readonly heightEm: number;
  readonly baselineEm: number;
}

/** One DOCX family's packaged substitute: the face, its filenames, and its line box. */
export interface FamilyPlan {
  readonly substitute: string;
  /** How closely the substitute keeps the family's widths, when not `metric`. */
  readonly match?: Exclude<FontSubstituteMatch, 'metric'>;
  readonly filePrefix: string;
  readonly extension?: 'otf';
  /**
   * The substitute ships no italic faces. Italic runs map to its upright faces, which the
   * renderer slants.
   */
  readonly uprightOnly?: true;
  /**
   * The real line box of the REQUESTED family, when the substitute's own vertical metrics
   * differ. Omitted means the substitute's `hhea` already agrees.
   *
   * Keyed by WEIGHT, because a real family's ascent moves with weight. Century Gothic's
   * own subsets say so: regular and italic share `hhea` 1989/-451, while bold is
   * 2032/-451 — a 0.84 pt taller line at 40 pt. One value for all four faces put every
   * bold line short. Slant does not move it, so italic reads the same entry as upright.
   */
  readonly lineMetrics?: {
    readonly 400: LineBox;
    readonly 700?: LineBox;
  };
}

/** The line box for one face of a plan; bold falls back to regular when unstated. */
export const planLineBox = (plan: FamilyPlan, weight: number): LineBox | undefined =>
  plan.lineMetrics === undefined
    ? undefined
    : weight >= 700
      ? (plan.lineMetrics[700] ?? plan.lineMetrics[400])
      : plan.lineMetrics[400];

/**
 * The asset file stem and extension of each packaged substitute face. The faces themselves are
 * named in core's substitution table; this maps a face name to its files on disk.
 */
const PACKAGED_FACE_FILES: ReadonlyMap<
  string,
  Pick<FamilyPlan, 'filePrefix' | 'extension'>
> = new Map([
  ['Carlito', { filePrefix: 'Carlito' }],
  ['Caladea', { filePrefix: 'Caladea' }],
  ['Liberation Serif', { filePrefix: 'LiberationSerif' }],
  ['Liberation Sans', { filePrefix: 'LiberationSans' }],
  ['Liberation Mono', { filePrefix: 'LiberationMono' }],
  ['TeX Gyre Adventor', { filePrefix: 'TeXGyreAdventor', extension: 'otf' }],
  ['Selawik', { filePrefix: 'Selawik' }],
]);

/**
 * The table rows with a packaged substitute, in table order. The substitution table is bundled
 * into this package at build time, so the package keeps no runtime dependency on the engine.
 */
const PACKAGED_ROWS = FONT_SUBSTITUTIONS.flatMap((row) => {
  const substitute = row.substitutes.find((one) => one.source === 'packaged');
  return substitute ? [{ row, substitute }] : [];
});

/** Each packaged substitute's plan, read from core's substitution table. */
export const FAMILY_PLANS: ReadonlyMap<DefaultFontFamily, FamilyPlan> = new Map(
  PACKAGED_ROWS.map(({ row, substitute }) => {
    const files = PACKAGED_FACE_FILES.get(substitute.family);
    if (!files) throw new Error(`fonts: no asset files for ${substitute.family}`);
    const plan: FamilyPlan = {
      substitute: substitute.family,
      ...(substitute.match === 'metric' ? {} : { match: substitute.match }),
      ...files,
      ...(substitute.uprightOnly ? { uprightOnly: true as const } : {}),
      ...(row.lineBox ? { lineMetrics: row.lineBox } : {}),
    };
    return [row.family as DefaultFontFamily, plan] as const;
  })
);

export const FACES: readonly {
  readonly suffix: string;
  readonly weight: number;
  readonly style: 'normal' | 'italic';
}[] = [
  { suffix: 'Regular', weight: 400, style: 'normal' },
  { suffix: 'Bold', weight: 700, style: 'normal' },
  { suffix: 'Italic', weight: 400, style: 'italic' },
  { suffix: 'BoldItalic', weight: 700, style: 'italic' },
];

/**
 * The packaged face that serves `face` of `plan`: the face itself, or its upright twin when
 * the plan ships no italics.
 */
export const planSourceFace = (
  plan: FamilyPlan,
  face: (typeof FACES)[number]
): (typeof FACES)[number] =>
  plan.uprightOnly && face.style === 'italic'
    ? FACES.find((upright) => upright.style === 'normal' && upright.weight === face.weight)!
    : face;

/** The asset filename for one face of one plan. */
export const planFaceFile = (plan: FamilyPlan, suffix: string): string =>
  `${plan.filePrefix}-${suffix}.${plan.extension ?? 'ttf'}`;

/**
 * Families this package substitutes for that the pinned Google catalog CANNOT serve, so
 * `googleFonts()` loads their packaged bytes rather than leaving them unresolved: the table rows
 * with a packaged substitute and no Google one.
 *
 * Cambria is here because the catalog's Caladea is a later build whose advance widths and
 * line height differ from Cambria's. The packaged Caladea 1.002 keeps them.
 */
export const PACKAGED_ONLY_FAMILIES: readonly DefaultFontFamily[] = Object.freeze(
  PACKAGED_ROWS.filter(({ row }) => !row.substitutes.some((one) => one.source === 'google')).map(
    ({ row }) => row.family as DefaultFontFamily
  )
);

/**
 * Other names of each packaged family, with the same advance widths, served from its bytes:
 * the aliases in the substitution table. Helvetica and Arial share every advance width.
 */
export const PACKAGED_ALIASES: ReadonlyMap<string, DefaultFontFamily> = new Map(
  PACKAGED_ROWS.flatMap(({ row }) =>
    (row.aliases ?? []).map((alias) => [alias, row.family as DefaultFontFamily] as const)
  )
);

/** One of the four packaged faces for each requested weight and style, in `FACES` order. */
export function packagedFaces(
  styles: readonly { readonly weight: number; readonly style: 'normal' | 'italic' }[]
): readonly (typeof FACES)[number][] {
  return FACES.filter((face) =>
    styles.some(
      (style) => (style.weight >= 600 ? 700 : 400) === face.weight && style.style === face.style
    )
  );
}

/**
 * The packaged faces that `faces` asks for under a declared family name, matched
 * case-insensitively, or all four faces when the request lists none.
 */
export function facesNeeded(
  faces:
    | readonly {
        readonly family: string;
        readonly weight: number;
        readonly style: 'normal' | 'italic';
      }[]
    | undefined
): (declared: string) => readonly (typeof FACES)[number][] {
  if (!faces) return () => FACES;
  const byFamily = new Map<string, { weight: number; style: 'normal' | 'italic' }[]>();
  for (const face of faces) {
    const fold = face.family.trim().toLowerCase();
    byFamily.set(fold, [...(byFamily.get(fold) ?? []), face]);
  }
  return (declared) => packagedFaces(byFamily.get(declared.trim().toLowerCase()) ?? []);
}

/**
 * The packaged faces of `family` that no earlier origin paints, under the document name or under
 * the substitute's own name. `covered` answers for one face key.
 */
export function uncoveredFaces(
  family: string,
  plan: FamilyPlan,
  covered: (family: string, weight: number, style: string) => boolean
): readonly (typeof FACES)[number][] {
  return FACES.filter((face) => {
    const source = planSourceFace(plan, face);
    return (
      !covered(family, face.weight, face.style) &&
      !covered(plan.substitute, source.weight, source.style)
    );
  });
}
