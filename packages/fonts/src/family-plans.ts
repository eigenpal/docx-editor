// Which packaged face stands in for which DOCX family, and how each one is named on disk.
//
// This lives apart from `index.ts` so the CI width-fidelity gate can IMPORT the table
// rather than restate its numbers. A gate that repeats a `lineMetrics` literal asserts
// that its own literal round-trips; only reading the shipped plan can catch a wrong one.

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

// A family added here also needs its authored average width in core's
// `layout/authored-average-widths.ts`, or East Asian text after it loses its automatic gap.
export const FAMILY_PLANS: ReadonlyMap<DefaultFontFamily, FamilyPlan> = new Map([
  ['Calibri', { substitute: 'Carlito', filePrefix: 'Carlito' }],
  ['Cambria', { substitute: 'Caladea', filePrefix: 'Caladea' }],
  ['Times New Roman', { substitute: 'Liberation Serif', filePrefix: 'LiberationSerif' }],
  ['Arial', { substitute: 'Liberation Sans', filePrefix: 'LiberationSans' }],
  ['Courier New', { substitute: 'Liberation Mono', filePrefix: 'LiberationMono' }],
  [
    'Century Gothic',
    {
      substitute: 'TeX Gyre Adventor',
      filePrefix: 'TeXGyreAdventor',
      extension: 'otf',
      // Century Gothic's own ascent/descent, read from the `hhea` of the subsets
      // that saved PDFs embed, over 2048 units per em:
      //   regular / italic  asc 1989  desc -451  gap 0
      //   bold / bold italic asc 2032 desc -451  gap 0
      // Adventor's own `hhea` is taller than either, so without this a Century Gothic
      // line paginates about 3% short.
      lineMetrics: {
        400: { heightEm: 1.19140625, baselineEm: 0.97119140625 },
        700: { heightEm: 1.21240234375, baselineEm: 0.9921875 },
      },
    },
  ],
  [
    'Segoe UI',
    {
      // Selawik's advance widths equal Segoe UI's (checked against the subsets that saved
      // PDFs embed). Its own `hhea` is 1.2 em; Segoe UI's line is
      //   ascender 2210  descender -514  gap 0, over 2048 units per em.
      substitute: 'Selawik',
      filePrefix: 'Selawik',
      uprightOnly: true,
      lineMetrics: { 400: { heightEm: 2724 / 2048, baselineEm: 2210 / 2048 } },
    },
  ],
]);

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
 * `googleFonts()` loads their packaged bytes rather than leaving them unresolved.
 *
 * Cambria is here because the catalog's Caladea is a later build whose advance widths and
 * line height differ from Cambria's. The packaged Caladea 1.002 keeps them.
 *
 * Calibri, Times New Roman and Courier New are absent because the catalog has
 * metric-compatible answers for them (Carlito, Tinos, Cousine). Arial's would be Arimo,
 * which google/fonts now ships variable-only.
 */
export const PACKAGED_ONLY_FAMILIES: readonly DefaultFontFamily[] = Object.freeze([
  'Cambria',
  'Century Gothic',
  'Segoe UI',
]);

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
