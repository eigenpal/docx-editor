import type {
  FontFaceRequest,
  FontSourceSubstitution,
  FontSubstituteMatch,
} from '../contracts/editor.ts';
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

/**
 * A face that stands in for a document font: a family name, or the family with how closely it
 * keeps the document font's widths. A family name alone means `metric`, the same widths.
 *
 * Mark a substitute `similar` unless its advance widths equal the original's. The font notice
 * and PDF export then report the family, because its lines can break at other places.
 *
 * @public
 */
export type FontSubstituteTarget =
  string | { readonly family: string; readonly match?: FontSubstituteMatch };

/** Options for loading application fonts when the editor resolves its font configuration. @public */
export interface CustomFontsOptions extends Omit<LoadFontsRequest, 'signal'> {
  /** Reports each failed face. Defaults to a console warning. Cancellation does not call this handler. */
  readonly onFailure?: (failure: FontLoadFailure) => void;
  /**
   * Document fonts to draw in a family of `sources`, keyed by the family name a document
   * writes. Family names match without regard to case.
   *
   * ```ts
   * customFonts({
   *   sources: brandSansFaces,
   *   substitute: {
   *     Calibri: 'Brand Sans', // the same widths
   *     Corbel: { family: 'Brand Sans', match: 'similar' },
   *   },
   * });
   * ```
   *
   * An earlier font source wins, so put `customFonts()` first for these substitutes to
   * replace the built-in ones of `packagedFonts()` and `googleFonts()`. The document keeps
   * the family names it names; only the faces that draw them change.
   *
   * @throws TypeError when an entry is not a family name or `{ family, match }`, or names a
   * family that `sources` does not list.
   */
  readonly substitute?: Readonly<Record<string, FontSubstituteTarget>>;
}

const FONT_SUBSTITUTE_MATCHES: ReadonlySet<unknown> = new Set<FontSubstituteMatch>([
  'metric',
  'near-metric',
  'similar',
  'coverage',
]);

/**
 * The `substitute` option as a map from the folded document family to the listed family and
 * its match. A `Map`, so a key such as `__proto__` is an ordinary family name.
 */
function substituteMap(
  substitute: CustomFontsOptions['substitute'],
  byFamily: ReadonlyMap<string, readonly FontUrlSource[]>
): ReadonlyMap<string, { readonly family: string; readonly match: FontSubstituteMatch }> {
  const map = new Map<string, { family: string; match: FontSubstituteMatch }>();
  if (substitute === undefined) return map;
  if (substitute === null || typeof substitute !== 'object' || Array.isArray(substitute))
    throw new TypeError('customFonts: `substitute` must be an object of document families.');
  for (const [documentFamily, target] of Object.entries(substitute)) {
    // An entry left `undefined` (`{ Tahoma: cond ? 'Lato' : undefined }`) is no entry.
    if (target === undefined) continue;
    const family = typeof target === 'string' ? target : target?.family;
    const match = typeof target === 'string' ? 'metric' : (target?.match ?? 'metric');
    if (typeof family !== 'string' || family.trim() === '' || !FONT_SUBSTITUTE_MATCHES.has(match))
      throw new TypeError(
        `customFonts: substitute[${JSON.stringify(documentFamily)}] must be a family name or ` +
          "{ family, match } with match 'metric', 'near-metric', 'similar', or 'coverage'; got " +
          JSON.stringify(target)?.slice(0, 120)
      );
    const listed = byFamily.get(familyKey(family));
    if (!listed)
      throw new TypeError(
        `customFonts: substitute[${JSON.stringify(documentFamily)}] names ${JSON.stringify(family)}, ` +
          `which \`sources\` does not list. Listed families: ${[...byFamily.values()]
            .map((faces) => JSON.stringify(faces[0]!.family))
            .join(', ')}.`
      );
    // The listed spelling, so the substitution names the face the sources register.
    map.set(familyKey(documentFamily), { family: listed[0]!.family, match });
  }
  return map;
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

/** The four static faces a document family can ask for. */
const STATIC_FACES: readonly (readonly [number, 'normal' | 'italic'])[] = [
  [400, 'normal'],
  [400, 'italic'],
  [700, 'normal'],
  [700, 'italic'],
];

/**
 * The listed faces that draw the substituted document families of a request, each with its
 * substitution. With `request.faces`, one face for each face the text uses in such a family.
 * Without it (an export asks so), the four static faces of each requested family that has a
 * substitute, so an export draws every face where the editor draws it.
 */
function substitutedFaces(
  byFamily: ReadonlyMap<string, readonly FontUrlSource[]>,
  substitutes: ReadonlyMap<
    string,
    { readonly family: string; readonly match: FontSubstituteMatch }
  >,
  request: FontResolutionRequest,
  resolved: ReadonlySet<string>
): readonly { readonly source: FontUrlSource; readonly substitution: FontSourceSubstitution }[] {
  if (substitutes.size === 0) return [];
  const wanted: Pick<FontFaceRequest, 'family' | 'weight' | 'style'>[] = request.faces
    ? [...request.faces]
    : [...request.families, request.defaultFamily].flatMap((family) =>
        substitutes.has(familyKey(family))
          ? STATIC_FACES.map(([weight, style]) => ({ family, weight, style }))
          : []
      );
  const planned = new Map<
    string,
    { source: FontUrlSource; substitution: FontSourceSubstitution }
  >();
  for (const face of wanted) {
    const target = substitutes.get(familyKey(face.family));
    // An earlier origin paints this face, or its substitute is the family itself.
    if (
      !target ||
      resolved.has(faceKey(face)) ||
      familyKey(target.family) === familyKey(face.family)
    )
      continue;
    const source = nearestFace(byFamily.get(familyKey(target.family)) ?? [], face);
    if (!source || planned.has(faceKey(face))) continue;
    planned.set(faceKey(face), {
      source,
      substitution: {
        from: { family: face.family, weight: face.weight, style: face.style },
        to: { family: source.family, weight: source.weight, style: source.style },
        ...(target.match === 'metric' ? {} : { match: target.match }),
      },
    });
  }
  return [...planned.values()];
}

/**
 * The fix for a face that a server could not read: Node.js `fetch` resolves neither a relative
 * URL nor a `file:` URL. Empty in a page, or when a `fetcher` reads the files.
 */
function serverUrlHint(failure: FontLoadFailure, fetcher: typeof fetch | undefined): string {
  if (typeof (globalThis as { readonly document?: unknown }).document !== 'undefined') return '';
  // A server has no page URL to resolve a relative URL against.
  if (!/^[a-z][a-z0-9+.-]*:/i.test(failure.url))
    return (
      ". On a server, a source url must be absolute, such as new URL('Font.ttf', import.meta.url).href" +
      (fetcher
        ? ''
        : ', read through `fetcher: createPackagedFileFetch({ trustedRoot, maxBytes })`')
    );
  // `createPackagedFileFetch` answers 404 for a file outside `trustedRoot`, as for a missing one.
  if (fetcher && failure.reason === 'httpError' && /^file:/i.test(failure.url))
    return '. The file is missing, or outside the `trustedRoot` of `createPackagedFileFetch`';
  if (fetcher || failure.reason !== 'networkError') return '';
  if (/^https?:/i.test(failure.url)) return '';
  return (
    '. On a server, use an absolute https URL, or read local files with ' +
    "`fetcher: createPackagedFileFetch({ trustedRoot, maxBytes })` from '@docx-editor.dev/core/export'"
  );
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
  const { onFailure, sources: listed, substitute, ...loadOptions } = options;
  const byFamily = new Map<string, FontUrlSource[]>();
  for (const source of listed) {
    if (typeof source?.family !== 'string') continue;
    const key = familyKey(source.family);
    byFamily.set(key, [...(byFamily.get(key) ?? []), source]);
  }
  const substitutes = substituteMap(substitute, byFamily);
  // Catalog metadata only: listing a family in the picker downloads nothing.
  const supportedFamilies = supportedFontFamilies([listed.map((source) => source?.family)]);
  const catalog = supportedFamilies.length > 0 ? { supportedFamilies } : {};

  return defineFontResolver(async (request: FontResolutionRequest): Promise<LoadFontsResult> => {
    if (request.signal?.aborted) throw request.signal.reason;
    const resolved = new Set((request.resolvedFaces ?? []).map(faceKey));
    const planned = substitutedFaces(byFamily, substitutes, request, resolved);
    const sources = [
      ...new Set([
        ...neededSources(byFamily, request, resolved),
        ...planned.map((entry) => entry.source),
      ]),
    ].filter((source) => !resolved.has(faceKey(source)));
    if (sources.length === 0 && planned.length === 0)
      return { ...catalog, sources: [], failures: [] };
    const result =
      sources.length === 0
        ? { sources: [], failures: [] }
        : await loadFonts({ ...loadOptions, sources, signal: request.signal });
    if (request.signal?.aborted) throw request.signal.reason;
    for (const failure of result.failures) {
      if (onFailure) onFailure(failure);
      else
        console.warn(
          `[fonts] ${failure.request.family} (${failure.url}): ${failure.reason}` +
            serverUrlHint(failure, loadOptions.fetcher)
        );
    }
    // A substitution only to a face that loaded here or that an earlier origin paints.
    const loaded = new Set([
      ...result.sources.map((source) => faceKey(source.request)),
      ...resolved,
    ]);
    const substitutions = planned
      .filter((entry) => loaded.has(faceKey(entry.substitution.to)))
      .map((entry) => entry.substitution);
    return {
      ...catalog,
      ...result,
      ...(substitutions.length > 0 ? { substitutions } : {}),
    };
  });
}
