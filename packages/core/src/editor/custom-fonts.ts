import type { FontFaceRequest } from '../contracts/editor.ts';
import { nearestFaceOrder } from '../layout/served-font-families.ts';
import { supportedFontFamilies } from '../layout/supported-font-families.ts';
import type { FontResolutionRequest } from './font-composition.ts';
import { defineFontResolver, type MarkedFontResolver } from './font-resolver.ts';
import {
  loadFonts,
  type FontLoadFailure,
  type FontUrlSource,
  type LoadFontsRequest,
  type LoadFontsResult,
} from './load-fonts.ts';

/** Options for loading application fonts when the editor resolves its font configuration. @public */
export interface CustomFontsOptions extends Omit<LoadFontsRequest, 'signal'> {
  /** Reports each failed face. Defaults to a console warning. Cancellation does not call this handler. */
  readonly onFailure?: (failure: FontLoadFailure) => void;
}

/** A font origin that supplies validated application font bytes on demand. @public */
export type CustomFontsResolver = MarkedFontResolver<
  (request: FontResolutionRequest) => Promise<LoadFontsResult>
>;

const familyKey = (family: string): string => family.trim().toLowerCase();
const faceKey = (face: Pick<FontFaceRequest, 'family' | 'weight' | 'style'>): string =>
  JSON.stringify([familyKey(face.family), face.weight, face.style]);

/**
 * The listed face that draws `need`. The editor measures a missing face with a stand-in in
 * {@link nearestFaceOrder}: the requested face, then weight 400 or 700, then the other style.
 * Run properties ask for weight 400 or 700 only (`w:b`, `CT_OnOff`, ECMA-376 Part 1
 * §17.3.2.1). When the family lists none of those faces, the nearest listed weight loads so
 * that paint has the family's own glyphs.
 */
function nearestFace(
  faces: readonly FontUrlSource[],
  need: Pick<FontFaceRequest, 'weight' | 'style'>
): FontUrlSource | undefined {
  for (const [weight, style] of nearestFaceOrder(need.weight, need.style)) {
    const exact = faces.find((face) => face.weight === weight && face.style === style);
    if (exact) return exact;
  }
  let best: FontUrlSource | undefined;
  let bestRank = Infinity;
  for (const face of faces) {
    const rank =
      (face.style === need.style ? 0 : 10_000) +
      Math.abs(face.weight - need.weight) * 2 +
      (face.weight > need.weight ? 1 : 0);
    if (rank < bestRank) {
      best = face;
      bestRank = rank;
    }
  }
  return best;
}

/**
 * The listed faces that a request needs. With `request.faces`, one face for each face the
 * text uses. Without it, every listed face of each requested family and the default family.
 */
function neededSources(
  byFamily: ReadonlyMap<string, readonly FontUrlSource[]>,
  request: FontResolutionRequest,
  resolved: ReadonlySet<string>
): readonly FontUrlSource[] {
  const needed = new Set<FontUrlSource>();
  if (request.faces) {
    for (const face of request.faces) {
      // An earlier origin paints this exact face, so no nearest face is needed for it.
      if (resolved.has(faceKey(face))) continue;
      const pick = nearestFace(byFamily.get(familyKey(face.family)) ?? [], face);
      if (pick) needed.add(pick);
    }
  } else {
    for (const family of [...request.families, request.defaultFamily]) {
      for (const face of byFamily.get(familyKey(family)) ?? []) needed.add(face);
    }
  }
  return [...needed];
}

/**
 * Supply application fonts without manual resolver wiring.
 *
 * Downloads only the faces that the document's text uses. Run fonts (`w:rFonts`, `CT_Fonts`,
 * ECMA-376 Part 1 §17.3.2.26) name the families. Bold and italics (`w:b`, `w:i`, `CT_OnOff`,
 * §17.3.2.1 and §17.3.2.16) select the faces. When an edit uses another face, such as bold or
 * a family picked from the font picker, the editor asks again and that face downloads then.
 * When no text has a layout yet, every listed face of the requested families and the
 * default family downloads.
 *
 * Every family in `sources` appears in the font picker before any download, through
 * `supportedFamilies`. For a requested weight or style without an exact face, the face that
 * the editor measures in its place downloads. Faces supplied by earlier origins are skipped by
 * family, weight, and style; family matching ignores case. URLs always come from `sources`,
 * never from document text.
 *
 * Uses {@link loadFonts} for validation, optional hash checks, and browser caching.
 * The editor registers the returned bytes under private aliases. This function does not
 * change the document's selected fonts or register page-wide family names.
 *
 * Constructing the resolver does not fetch. Cancellation of the document load rejects
 * with `signal.reason`, without warnings or `onFailure` calls. Other face failures are
 * reported once per resolution, and successful faces remain available to the editor.
 *
 * ```ts
 * const fonts = useFonts(
 *   customFonts({ sources: companyFontFiles, onFailure: reportFontFailure }),
 *   packagedFonts(),
 *   googleFonts(),
 * );
 * ```
 *
 * To download every listed face before the document opens, pass the result of
 * {@link loadFonts} to the editor instead.
 * @public
 */
export function customFonts(options: CustomFontsOptions): CustomFontsResolver {
  const { onFailure, sources: listed, ...loadOptions } = options;
  const byFamily = new Map<string, FontUrlSource[]>();
  for (const source of listed) {
    if (typeof source?.family !== 'string') continue;
    const key = familyKey(source.family);
    byFamily.set(key, [...(byFamily.get(key) ?? []), source]);
  }
  // Catalog metadata only: listing a family in the picker downloads nothing.
  const supportedFamilies = supportedFontFamilies([listed.map((source) => source?.family)]);
  const catalog = supportedFamilies.length > 0 ? { supportedFamilies } : {};

  return defineFontResolver(async (request: FontResolutionRequest): Promise<LoadFontsResult> => {
    if (request.signal?.aborted) throw request.signal.reason;
    const resolved = new Set((request.resolvedFaces ?? []).map(faceKey));
    const sources = neededSources(byFamily, request, resolved).filter(
      (source) => !resolved.has(faceKey(source))
    );
    if (sources.length === 0) return { ...catalog, sources: [], failures: [] };
    const result = await loadFonts({ ...loadOptions, sources, signal: request.signal });
    if (request.signal?.aborted) throw request.signal.reason;
    for (const failure of result.failures) {
      if (onFailure) onFailure(failure);
      else console.warn(`[fonts] ${failure.request.family} (${failure.url}): ${failure.reason}`);
    }
    return { ...catalog, ...result };
  });
}
