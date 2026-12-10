// @docx-editor.dev/fonts/google — the on-demand half.
//
// Pins the promises that make fetching-on-open defensible: nothing goes out for a family
// the document did not name, a name is only ever a lookup key (never a URL fragment),
// every URL is pinned to one of the recorded revisions, and a substituted name resolves
// to its metric-compatible target.

import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  GOOGLE_FONTS_REVISION,
  GOOGLE_FONT_CATALOG,
  GOOGLE_FONT_FAMILIES,
  GOOGLE_METRIC_SUBSTITUTES,
  googleFonts,
} from '../google-fonts.ts';
import { setFontDigestCheckForTests } from '../byte-cache.ts';

// The fakes below serve zero bytes of the catalogued size, so the digest check is off in this
// file only. The switch is module state, so it is restored for the next file in one process.
// `google-source.test.ts` covers the digest check with real bytes.
beforeAll(() => setFontDigestCheckForTests(false));
afterAll(() => setFontDigestCheckForTests(true));

/**
 * A fetcher that serves catalogued byte lengths without touching the network, and reads
 * the package's OWN assets from disk — `googleFonts()` answers a family the catalog
 * cannot match from the bundle, over this same fetcher.
 */
function fakeFetcher(): { fetcher: typeof fetch; requested: string[] } {
  const requested: string[] = [];
  const fetcher = ((input: RequestInfo | URL) => {
    const url = String(input);
    requested.push(url);
    if (url.startsWith('file:')) {
      return Promise.resolve(new Response(new Uint8Array(readFileSync(new URL(url)))));
    }
    const face = GOOGLE_FONT_CATALOG.find((entry) => entry.url === url);
    if (!face) return Promise.resolve(new Response(null, { status: 404 }));
    return Promise.resolve(new Response(new Uint8Array(face.byteLength)));
  }) as typeof fetch;
  return { fetcher, requested };
}

const resolve = (
  families: readonly string[],
  fetcher: typeof fetch,
  options: Parameters<typeof googleFonts>[0] = {}
) =>
  googleFonts({ ...options, fetcher, onFailure: options.onFailure ?? (() => {}) })({
    families,
    defaultFamily: 'Calibri',
  });

/**
 * The same, with a default family the catalog does not cover — so `sources` reflects the
 * declared families ALONE. `resolve` always drags Carlito in as Calibri's stand-in, which
 * is right for the default-family behaviour and useless for asserting what one name did.
 */
const resolveOnly = (
  families: readonly string[],
  fetcher: typeof fetch,
  options: Parameters<typeof googleFonts>[0] = {}
) =>
  googleFonts({ ...options, fetcher, onFailure: options.onFailure ?? (() => {}) })({
    families,
    defaultFamily: 'No Such Family',
  });

/**
 * The ONLY commits a catalogued URL may name.
 *
 * Written out rather than pattern-matched. A 40-hex regex says "this looks like a commit",
 * which a mutable branch tip also satisfies — and the whole safety argument for fetching a
 * document-declared family is that the bytes come from a commit nobody can move. A
 * regeneration that re-pins anything has to change this list, in a diff a human reads.
 *
 * `bun run check:google-catalog` enforces the same rule from the generator's own
 * `ALLOWED_REVISIONS`; this is its offline twin, so the pin is guarded on both sides.
 */
const PINNED_REVISIONS: readonly string[] = [
  // The main catalog revision, re-exported by the generated file.
  GOOGLE_FONTS_REVISION,
  // Montserrat and Montserrat Light: the last revision that shipped static instances.
  '160c7fe82ecb74b108d886ed8d27762f6e346163',
  // Open Sans: the last revision before its variable-only release.
  'beaec0837bd21524b57ecb435158f9011fc03999',
  // Roboto: the last revision that shipped its `static/` directory.
  'ff11ed915971ee26c88f442f37308142d4217979',
  // Arimo 1.23: the last hinted static build, with Arial's widths.
  '5e49edbd1875f214e0decae1e24b200066780fa8',
  // Gelasio 1.007: the last static build, with Georgia's widths.
  '2d8576e38a5b75cd626f89be7a06a03702e94eed',
];

describe('catalog', () => {
  test('every family ships all four faces, pinned to one of the recorded revisions', () => {
    const byFamily = new Map<string, Set<string>>();
    const offPin: string[] = [];
    for (const face of GOOGLE_FONT_CATALOG) {
      const revision = face.url.match(
        /^https:\/\/cdn\.jsdelivr\.net\/gh\/google\/fonts@([0-9a-f]{40})\//
      )?.[1];
      if (revision === undefined || !PINNED_REVISIONS.includes(revision)) {
        offPin.push(`${face.family} ${face.weight}/${face.style}: ${face.url}`);
      }
      expect(face.hash).toMatch(/^sha256:[0-9a-f]{64}$/);
      const faces = byFamily.get(face.family) ?? new Set<string>();
      faces.add(`${face.weight}/${face.style}`);
      byFamily.set(face.family, faces);
    }
    // Collected, so a regeneration that moved several faces names them all at once.
    expect(offPin).toEqual([]);
    expect(byFamily.size).toBe(GOOGLE_FONT_FAMILIES.length);
    for (const [family, faces] of byFamily) {
      expect(`${family}:${faces.size}`).toBe(`${family}:4`);
    }
  });

  test('every catalogued URL names a static instance, never a variable file', () => {
    // The shaper refuses variation axes, so a variable file would render every weight at
    // its default instance and paginate bold as regular. The generator rejects an `fvar`
    // table at build time; this is the committed catalog's own witness, and the thing a
    // variable file is recognisable by in a URL is the axis list in its NAME —
    // `Montserrat[wght].ttf`, `Family-Italic[wdth,wght].ttf`.
    for (const face of GOOGLE_FONT_CATALOG) {
      const file = face.url.slice(face.url.lastIndexOf('/') + 1);
      expect(`${face.family} ${face.weight}/${face.style}: ${file}`).toMatch(
        /: [\w-]+-[A-Za-z]+\.ttf$/
      );
    }
  });

  test('Montserrat is served from the last revision that shipped static instances', () => {
    // Its current upstream family is variable-only, so the two Montserrat entries are
    // pinned to an older commit than the rest of the catalog. Both halves matter: the
    // FILES have to be the named static instances, and the revision has to be the one
    // that still carries them.
    expect(GOOGLE_FONT_FAMILIES).toContain('Montserrat');
    expect(GOOGLE_FONT_FAMILIES).toContain('Montserrat Light');
    // BOTH families, not just the base one. `Montserrat Light` is the same directory at
    // the same old commit, drawing the Light/SemiBold instances; re-pinning it to head
    // would name four files that do not exist there.
    const expected: Readonly<Record<string, readonly string[]>> = {
      Montserrat: [
        'Montserrat-Bold.ttf',
        'Montserrat-BoldItalic.ttf',
        'Montserrat-Italic.ttf',
        'Montserrat-Regular.ttf',
      ],
      'Montserrat Light': [
        'Montserrat-Light.ttf',
        'Montserrat-LightItalic.ttf',
        'Montserrat-SemiBold.ttf',
        'Montserrat-SemiBoldItalic.ttf',
      ],
    };
    for (const [family, files] of Object.entries(expected)) {
      const faces = GOOGLE_FONT_CATALOG.filter((face) => face.family === family);
      expect(faces.map((face) => face.url.slice(face.url.lastIndexOf('/') + 1)).sort()).toEqual([
        ...files,
      ]);
      expect(
        faces.map((face) => `${family}: ${face.url.includes(`@${GOOGLE_FONTS_REVISION}/`)}`)
      ).toEqual(faces.map(() => `${family}: false`));
    }
  });

  test('Roboto and Open Sans are served from revisions that still ship static faces', () => {
    // Both are variable-only upstream. The picker lists them wherever `googleFonts()` is
    // configured, so each needs all four faces at a pinned commit, not at the catalog head.
    const expected: Readonly<Record<string, readonly string[]>> = {
      'Open Sans': [
        'OpenSans-Bold.ttf',
        'OpenSans-BoldItalic.ttf',
        'OpenSans-Italic.ttf',
        'OpenSans-Regular.ttf',
      ],
      Roboto: [
        'Roboto-Bold.ttf',
        'Roboto-BoldItalic.ttf',
        'Roboto-Italic.ttf',
        'Roboto-Regular.ttf',
      ],
    };
    for (const [family, files] of Object.entries(expected)) {
      const faces = GOOGLE_FONT_CATALOG.filter((face) => face.family === family);
      expect(faces.map((face) => face.url.slice(face.url.lastIndexOf('/') + 1)).sort()).toEqual([
        ...files,
      ]);
      expect(
        faces.map((face) => `${family}: ${face.url.includes(`@${GOOGLE_FONTS_REVISION}/`)}`)
      ).toEqual(faces.map(() => `${family}: false`));
    }
  });

  test('every metric substitute target is actually catalogued', () => {
    for (const target of Object.values(GOOGLE_METRIC_SUBSTITUTES)) {
      expect(GOOGLE_FONT_FAMILIES).toContain(target);
    }
  });
});

describe('googleFonts resolver', () => {
  test('fetches ONLY the families the document declared', async () => {
    const { fetcher, requested } = fakeFetcher();
    const fragment = await resolve(['Tinos'], fetcher);
    // Four faces of Tinos, plus the four the default family (Calibri -> Carlito) needs.
    expect(fragment.sources.map((source) => source.request.family).sort()).toEqual([
      'Carlito',
      'Carlito',
      'Carlito',
      'Carlito',
      'Tinos',
      'Tinos',
      'Tinos',
      'Tinos',
    ]);
    expect(requested).toHaveLength(8);
    expect(requested.every((url) => /\/(tinos|carlito)\//.test(url))).toBe(true);
    expect(fragment.failures).toHaveLength(0);
  });

  test('a document naming nothing catalogued makes no request at all', async () => {
    const { fetcher, requested } = fakeFetcher();
    const fragment = await googleFonts({ fetcher })({
      families: ['Wingdings', 'Tahoma', 'Some Corporate Face'],
      defaultFamily: 'Wingdings',
    });
    expect(requested).toHaveLength(0);
    expect(fragment.sources).toHaveLength(0);
    expect(fragment.substitutions).toHaveLength(0);
  });

  test('a DOCX family resolves through its metric-compatible stand-in', async () => {
    const { fetcher } = fakeFetcher();
    const fragment = await resolve(['Times New Roman'], fetcher);
    const substitution = fragment.substitutions.find(
      (entry) =>
        entry.from.family === 'Times New Roman' &&
        entry.from.weight === 700 &&
        entry.from.style === 'normal'
    );
    expect(substitution?.to).toEqual({ family: 'Tinos', weight: 700, style: 'normal' });
    // The SOURCE speaks the catalog name; only the substitution speaks the document's.
    expect(fragment.sources.every((source) => source.request.family !== 'Times New Roman')).toBe(
      true
    );
  });

  test('each Google substitute of the substitution table resolves', async () => {
    const { fetcher } = fakeFetcher();
    const expected: Readonly<Record<string, string>> = {
      Arial: 'Arimo',
      Helvetica: 'Arimo',
      Georgia: 'Gelasio',
      Consolas: 'Anonymous Pro',
      'Lucida Console': 'Cousine',
      'Calibri Light': 'Carlito',
      Corbel: 'Carlito',
      Constantia: 'PT Serif',
    };
    const fragment = await resolveOnly(Object.keys(expected), fetcher);
    for (const [family, target] of Object.entries(expected)) {
      const regular = fragment.substitutions.find(
        (entry) =>
          entry.from.family === family && entry.from.weight === 400 && entry.from.style === 'normal'
      );
      expect(regular?.to.family).toBe(target);
    }
    expect(GOOGLE_METRIC_SUBSTITUTES.Arial).toBe('Arimo');
    expect(GOOGLE_METRIC_SUBSTITUTES.Georgia).toBe('Gelasio');
    // Only the substitutes with the same widths are metric-compatible.
    expect(GOOGLE_METRIC_SUBSTITUTES.Consolas).toBeUndefined();
    expect(GOOGLE_METRIC_SUBSTITUTES['Calibri Light']).toBeUndefined();
  });

  test('a family the catalog cannot match resolves from the packaged assets', async () => {
    // No google/fonts family is metric-compatible with Century Gothic. The package's own
    // TeX Gyre Adventor answers it, over the SAME fetcher, so `googleFonts()` is the
    // on-demand path for it and makes no third-party request.
    const { fetcher, requested } = fakeFetcher();
    const fragment = await resolveOnly(['century gothic'], fetcher);
    expect(fragment.sources).toHaveLength(4);
    expect(fragment.sources.every((source) => source.request.family === 'TeX Gyre Adventor')).toBe(
      true
    );
    expect(requested.every((url) => url.includes('TeXGyreAdventor'))).toBe(true);
    // Keyed on the document's own spelling, and carrying the family's own line box —
    // PER WEIGHT, because Century Gothic's bold ascent is 2032 against the regular 1989.
    expect(
      fragment.substitutions.map(
        (entry) =>
          `${entry.from.family}/${entry.from.weight}/${entry.from.style}->${entry.to.family}@${entry.lineMetrics?.heightEm}`
      )
    ).toEqual([
      'century gothic/400/normal->TeX Gyre Adventor@1.19140625',
      'century gothic/700/normal->TeX Gyre Adventor@1.21240234375',
      'century gothic/400/italic->TeX Gyre Adventor@1.19140625',
      'century gothic/700/italic->TeX Gyre Adventor@1.21240234375',
    ]);
  });

  test('Cambria resolves from the packaged Caladea, not the catalog build', async () => {
    // The catalog's Caladea has other advance widths and line height than Cambria. The
    // packaged Caladea 1.002 keeps them, so Cambria never reaches the CDN.
    const { fetcher, requested } = fakeFetcher();
    const fragment = await resolveOnly(['cambria'], fetcher, { loading: 'eager' });
    expect(fragment.sources).toHaveLength(4);
    expect(fragment.sources.every((source) => source.id.startsWith('default-fonts:'))).toBe(true);
    expect(requested.every((url) => url.startsWith('file:') && url.includes('Caladea'))).toBe(true);
    expect(new Set(fragment.substitutions.map((entry) => entry.from.family))).toEqual(
      new Set(['cambria'])
    );
    // A document that names Caladea itself still gets the catalog family.
    const direct = fakeFetcher();
    await resolveOnly(['Caladea'], direct.fetcher);
    expect(direct.requested.some((url) => new URL(url).hostname === 'cdn.jsdelivr.net')).toBe(true);
  });

  test('Montserrat family names resolve directly to their static faces', async () => {
    const { fetcher } = fakeFetcher();
    const fragment = await resolveOnly(['Montserrat', 'Montserrat Light'], fetcher);
    expect(fragment.sources).toHaveLength(8);
    expect(new Set(fragment.sources.map((source) => source.request.family))).toEqual(
      new Set(['Montserrat', 'Montserrat Light'])
    );
    expect(fragment.substitutions).toHaveLength(0);
  });

  test('allow names the SERVING face for a packaged family, not the document name', async () => {
    // `allow` is a list of faces that may load, so a packaged family is named by its
    // substitute. Naming the document family instead resolves to nothing — correct per the
    // documented semantics, and a foot-gun worth pinning in both directions.
    const served = fakeFetcher();
    const byServingName = await resolveOnly(['Century Gothic'], served.fetcher, {
      allow: ['TeX Gyre Adventor'],
    });
    expect(byServingName.sources).toHaveLength(4);
    expect(
      byServingName.sources.every((source) => source.request.family === 'TeX Gyre Adventor')
    ).toBe(true);

    const documentName = fakeFetcher();
    const byDocumentName = await resolveOnly(['Century Gothic'], documentName.fetcher, {
      allow: ['Century Gothic'],
    });
    expect(byDocumentName.sources).toHaveLength(0);
    expect(byDocumentName.substitutions).toHaveLength(0);
    expect(documentName.requested).toHaveLength(0);
  });

  test('an explicit substitute overrides the packaged answer for that family', async () => {
    // The bundled face is a DEFAULT, not a floor. Checking it before the substitution map
    // made Century Gothic the one family `substitute` could not redirect, and under
    // `allow` the two options together resolved to nothing at all.
    const { fetcher, requested } = fakeFetcher();
    const fragment = await resolveOnly(['Century Gothic'], fetcher, {
      substitute: { 'Century Gothic': 'Lato' },
    });
    expect(fragment.sources.every((source) => source.request.family === 'Lato')).toBe(true);
    expect(fragment.sources).toHaveLength(4);
    expect(requested.some((url) => url.includes('TeXGyreAdventor'))).toBe(false);

    const narrowed = fakeFetcher();
    const allowed = await resolveOnly(['Century Gothic'], narrowed.fetcher, {
      allow: ['Lato'],
      substitute: { 'Century Gothic': 'Lato' },
    });
    expect(allowed.sources).toHaveLength(4);
    expect(allowed.sources.every((source) => source.request.family === 'Lato')).toBe(true);
  });

  test('a family named directly needs no substitution entry', async () => {
    const { fetcher } = fakeFetcher();
    const fragment = await resolve(['Cousine'], fetcher);
    expect(fragment.substitutions.some((entry) => entry.from.family === 'Cousine')).toBe(false);
  });

  test('a file-supplied name is a lookup key, never part of a URL', async () => {
    const { fetcher, requested } = fakeFetcher();
    const hostile = [
      '../../../etc/passwd',
      'https://evil.example/font.ttf',
      'Tinos/../../evil',
      // Escaped, never a literal NUL: an embedded control byte makes git treat the
      // whole file as binary, which costs every reviewer the diff.
      'Tinos\u0000',
    ];
    const fragment = await resolve(hostile, fetcher);
    // Only the default family's stand-in was fetched; every hostile name missed the catalog.
    expect(requested.every((url) => url.includes('/carlito/'))).toBe(true);
    expect(fragment.sources.every((source) => source.request.family === 'Carlito')).toBe(true);
  });

  test('a family named in a prototype key resolves like any other miss', async () => {
    // `substitutes[declared]` on a plain object answers `Object` for "constructor", and
    // the lookup went on to call `.toLowerCase()` on a function. One `w:rFonts` was enough
    // to reject the whole resolver, which the engine degrades to the fixed measurer — so
    // an odd family name cost the document EVERY other family's fonts too.
    const { fetcher } = fakeFetcher();
    for (const hostile of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__']) {
      const fragment = await resolveOnly([hostile, 'Tinos'], fetcher);
      expect(fragment.sources.some((source) => source.request.family === 'Tinos')).toBe(true);
      expect(fragment.sources.every((source) => source.request.family === 'Tinos')).toBe(true);
    }
  });

  test('a substituted family matches however the document spelled it', async () => {
    // Font names match case-insensitively and the catalog lookup always did, but
    // the substitution map was keyed exact-case: `w:ascii="calibri"` resolved to nothing
    // while "Calibri" resolved to four faces.
    const { fetcher } = fakeFetcher();
    for (const spelling of ['Calibri', 'calibri', 'CALIBRI']) {
      const fragment = await resolveOnly([spelling], fetcher, { substitute: {} });
      expect(fragment.sources.length).toBeGreaterThan(0);
      expect(fragment.sources.every((source) => source.request.family === 'Carlito')).toBe(true);
      // The substitution speaks the document's own spelling, because the painter finds a
      // face's alias under the name the run actually wrote.
      expect(fragment.substitutions.every((entry) => entry.from.family === spelling)).toBe(true);
    }
  });

  test('a catalogued family spelled in another case still paints', async () => {
    const { fetcher } = fakeFetcher();
    const fragment = await resolveOnly(['tinos'], fetcher);
    expect(fragment.sources.every((source) => source.request.family === 'Tinos')).toBe(true);
    // Face keys are case-sensitive, so "tinos" needs an entry pointing at the "Tinos"
    // face or it would measure shaped and paint in whatever the platform picks.
    expect(
      fragment.substitutions.some(
        (entry) => entry.from.family === 'tinos' && entry.to.family === 'Tinos'
      )
    ).toBe(true);
  });

  test('`allow` closes the catalog down to a short list', async () => {
    const { fetcher, requested } = fakeFetcher();
    const fragment = await resolve(['Tinos', 'Cousine'], fetcher, { allow: ['Tinos'] });
    expect(requested.every((url) => url.includes('/tinos/'))).toBe(true);
    expect(fragment.sources.every((source) => source.request.family === 'Tinos')).toBe(true);
  });

  test('an app substitution overrides the built-in map', async () => {
    // Calibri, not an uncatalogued name: the built-in map already answers Calibri with
    // Carlito, so this is the entry being OVERRIDDEN rather than merely added.
    const { fetcher } = fakeFetcher();
    const fragment = await resolveOnly(['Calibri'], fetcher, { substitute: { Calibri: 'Tinos' } });
    // Counted before the `every`, which is vacuously true on an empty list.
    expect(fragment.sources).toHaveLength(4);
    expect(fragment.sources.every((source) => source.request.family === 'Tinos')).toBe(true);
    expect(fragment.substitutions).toHaveLength(4);
    expect(
      fragment.substitutions.every(
        (entry) => entry.from.family === 'Calibri' && entry.to.family === 'Tinos'
      )
    ).toBe(true);
  });

  test('an app substitution beats a direct catalog match on the same name', async () => {
    // The substitution map is consulted BEFORE the catalog, so a family catalogued under
    // its own name can still be redirected. Documented order; nothing covered it, and the
    // guide described the reverse.
    const { fetcher, requested } = fakeFetcher();
    expect(GOOGLE_FONT_FAMILIES).toContain('Lato');
    const fragment = await resolveOnly(['Lato'], fetcher, { substitute: { Lato: 'Tinos' } });
    expect(fragment.sources).toHaveLength(4);
    expect(fragment.sources.every((source) => source.request.family === 'Tinos')).toBe(true);
    expect(requested).toHaveLength(4);
    expect(requested.every((url) => url.includes('/tinos/'))).toBe(true);
    expect(fragment.substitutions).toHaveLength(4);
    expect(
      fragment.substitutions.every(
        (entry) => entry.from.family === 'Lato' && entry.to.family === 'Tinos'
      )
    ).toBe(true);
  });

  test('bytes that are not the catalogued length are refused, not admitted', async () => {
    const failures: string[] = [];
    const fetcher = ((_input: RequestInfo | URL) =>
      Promise.resolve(new Response(new Uint8Array(7)))) as typeof fetch;
    const fragment = await googleFonts({
      fetcher,
      onFailure: (failure) => failures.push(failure.diagnostic),
    })({ families: ['Tinos'], defaultFamily: 'Tinos' });
    expect(fragment.sources).toHaveLength(0);
    expect(failures).toHaveLength(4);
    expect(failures[0]).toContain('unexpected byte length 7');
  });

  test('an HTTP failure degrades that face and reports it, leaving the rest usable', async () => {
    const failures: string[] = [];
    const { fetcher: ok } = fakeFetcher();
    const fetcher = ((input: RequestInfo | URL) =>
      String(input).includes('-Bold.ttf')
        ? Promise.resolve(new Response(null, { status: 503 }))
        : ok(input)) as typeof fetch;
    const fragment = await googleFonts({
      fetcher,
      onFailure: (failure) => failures.push(failure.diagnostic),
    })({ families: ['Cousine'], defaultFamily: 'Cousine' });
    expect(failures).toEqual(['HTTP 503']);
    expect(fragment.sources).toHaveLength(3);
    // The record names the face, so the editor keeps other faces from standing in for it.
    expect(fragment.failures.map((failure) => failure.request)).toEqual([
      { family: 'Cousine', weight: 700, style: 'normal' },
    ]);
  });

  test('sources carry the catalogued hash, so the engine can re-derive and refuse drift', async () => {
    const { fetcher } = fakeFetcher();
    const fragment = await resolve(['Tinos'], fetcher);
    for (const source of fragment.sources) {
      const catalogued = GOOGLE_FONT_CATALOG.find(
        (face) =>
          face.family === source.request.family &&
          face.weight === source.request.weight &&
          face.style === source.request.style
      );
      expect(source.hash).toBe(catalogued!.hash);
    }
  });

  test('resolution order does not change the composed result', async () => {
    const { fetcher } = fakeFetcher();
    const first = await resolve(['Tinos', 'Cousine'], fetcher);
    const second = await resolve(['Cousine', 'Tinos'], fetcher);
    expect(first.sources.map((source) => source.id)).toEqual(second.sources.map((s) => s.id));
  });

  const FOUR_FACES = [
    { weight: 400, style: 'normal' as const },
    { weight: 700, style: 'normal' as const },
    { weight: 400, style: 'italic' as const },
    { weight: 700, style: 'italic' as const },
  ];
  const allFacesOf = (family: string) => FOUR_FACES.map((face) => ({ family, ...face }));

  test('never asks the CDN for a WORD name an earlier origin already substituted for', async () => {
    const { fetcher, requested } = fakeFetcher();
    // Only the document's own name is reported, which is what `packagedFonts()` covering
    // Calibri looks like from here. Carlito must not be fetched on its account.
    const fragment = await googleFonts({ fetcher, onFailure: () => {} })({
      families: ['Cousine'],
      defaultFamily: 'Calibri',
      resolvedFaces: allFacesOf('calibri'),
    });

    expect(requested.some((url) => url.includes('Carlito'))).toBe(false);
    expect(requested).toHaveLength(4);
    expect(new Set(fragment.sources.map((source) => source.request.family))).toEqual(
      new Set(['Cousine'])
    );
  });

  test('never asks the CDN for a catalog FACE an earlier origin already supplied', async () => {
    const { fetcher, requested } = fakeFetcher();
    // Only the FACE is reported — an origin that handed over Carlito bytes without saying
    // which document name they stand in for. The substitution here maps Calibri onto exactly
    // that face, so matching on the declared name alone would fetch it a second time.
    const fragment = await googleFonts({ fetcher, onFailure: () => {} })({
      families: ['Cousine'],
      defaultFamily: 'Calibri',
      resolvedFaces: allFacesOf('Carlito'),
    });

    expect(requested.every((url) => url.includes('Cousine'))).toBe(true);
    expect(requested).toHaveLength(4);
    expect(new Set(fragment.sources.map((source) => source.request.family))).toEqual(
      new Set(['Cousine'])
    );
  });

  test('a PARTLY covered family is fetched whole, so no face is left without bytes', async () => {
    const { fetcher, requested } = fakeFetcher();
    // Regular Carlito only. Reading that as "Calibri is covered" left bold and the italics
    // with neither bytes nor a substitution.
    const fragment = await googleFonts({ fetcher, onFailure: () => {} })({
      families: [],
      defaultFamily: 'Calibri',
      resolvedFaces: [{ family: 'Carlito', weight: 400, style: 'normal' }],
    });

    expect(requested.every((url) => url.includes('Carlito'))).toBe(true);
    expect(requested).toHaveLength(4);
    expect(fragment.substitutions).toHaveLength(4);
  });

  test('never re-reads a BUNDLED family an earlier origin already supplied', async () => {
    const { fetcher, requested } = fakeFetcher();
    // The composition this package advertises: `[packagedFonts(), googleFonts()]` on a
    // document naming Century Gothic. Both resolvers answer that family from the SAME
    // bundled bytes, so without this the pair read TeX Gyre Adventor twice — 709,200
    // duplicate bytes, in exactly the shape `resolvedFaces` exists to prevent.
    const fragment = await googleFonts({ fetcher, onFailure: () => {} })({
      families: ['Century Gothic'],
      defaultFamily: 'Tinos',
      resolvedFaces: allFacesOf('TeX Gyre Adventor'),
    });

    expect(requested.some((url) => url.includes('TeXGyreAdventor'))).toBe(false);
    expect(fragment.sources.some((source) => source.request.family === 'TeX Gyre Adventor')).toBe(
      false
    );
  });

  test('a PARTLY covered bundled family is read whole, so no face is left without bytes', async () => {
    const { fetcher } = fakeFetcher();
    // Regular only. The same all-faces-or-none rule the catalog path uses: skipping here
    // would leave bold and the italics with no bytes at all.
    const fragment = await googleFonts({ fetcher, onFailure: () => {} })({
      families: ['Century Gothic'],
      defaultFamily: 'Tinos',
      resolvedFaces: [{ family: 'TeX Gyre Adventor', weight: 400, style: 'normal' }],
    });

    expect(
      fragment.sources.filter((source) => source.request.family === 'TeX Gyre Adventor')
    ).toHaveLength(4);
  });

  test('successful signal-scoped loads seed the immutable cache for later exports', async () => {
    const { fetcher, requested } = fakeFetcher();
    const resolver = googleFonts({ fetcher, onFailure: () => {} });
    await resolver({
      families: ['Tinos'],
      defaultFamily: 'No Such Family',
      signal: new AbortController().signal,
    });
    await resolver({
      families: ['Tinos'],
      defaultFamily: 'No Such Family',
      signal: new AbortController().signal,
    });
    expect(requested).toHaveLength(4);
  });

  test('an aborted signal-scoped load is cancellable, never cached, and can retry', async () => {
    let failing = true;
    let calls = 0;
    let observedSignals = 0;
    const fetcher = ((input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1;
      const face = GOOGLE_FONT_CATALOG.find((entry) => entry.url === String(input));
      if (!face) return Promise.resolve(new Response(null, { status: 404 }));
      if (!failing) return Promise.resolve(new Response(new Uint8Array(face.byteLength)));
      if (init?.signal) observedSignals += 1;
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => reject(init.signal?.reason ?? new Error('aborted')),
          { once: true }
        );
      });
    }) as typeof fetch;
    const resolver = googleFonts({ fetcher, onFailure: () => {} });
    const controller = new AbortController();
    const first = resolver({
      families: ['Tinos'],
      defaultFamily: 'No Such Family',
      signal: controller.signal,
    });
    queueMicrotask(() => controller.abort('deadline'));
    expect((await first).sources).toHaveLength(0);
    expect(observedSignals).toBe(4);

    failing = false;
    const retried = await resolver({
      families: ['Tinos'],
      defaultFamily: 'No Such Family',
      signal: new AbortController().signal,
    });
    expect(retried.sources).toHaveLength(4);
    expect(calls).toBe(8);
  });

  test('concurrent signal-scoped loads share one download per face', async () => {
    // Server exports always pass a signal. Two documents naming the same face must not cost
    // two CDN downloads, and one caller aborting must not cancel the other's shared fetch.
    let calls = 0;
    const resolveByUrl = new Map<string, (response: Response) => void>();
    const fetcher = ((input: RequestInfo | URL) => {
      calls += 1;
      const face = GOOGLE_FONT_CATALOG.find((entry) => entry.url === String(input));
      if (!face) return Promise.resolve(new Response(null, { status: 404 }));
      return new Promise<Response>((resolve) => resolveByUrl.set(face.url, resolve));
    }) as typeof fetch;
    const resolver = googleFonts({ fetcher, onFailure: () => {} });
    const abandoning = new AbortController();
    const first = resolver({
      families: ['Tinos'],
      defaultFamily: 'No Such Family',
      signal: abandoning.signal,
    });
    await Promise.resolve();
    const second = resolver({
      families: ['Tinos'],
      defaultFamily: 'No Such Family',
      signal: new AbortController().signal,
    });
    await Promise.resolve();
    const sharedCalls = calls;
    // One waiter abandons; the survivor keeps the shared fetch alive to completion.
    abandoning.abort('first-caller-deadline');
    expect((await first).sources).toHaveLength(0);
    for (const [url, resolve] of resolveByUrl) {
      const face = GOOGLE_FONT_CATALOG.find((entry) => entry.url === url)!;
      resolve(new Response(new Uint8Array(face.byteLength)));
    }
    expect((await second).sources).toHaveLength(4);
    expect(calls).toBe(sharedCalls);
    expect(sharedCalls).toBe(4);
  });

  test('a signal-scoped retry can replace a stranded shared request without late cache deletion', async () => {
    let retrying = false;
    let calls = 0;
    const rejectStranded: ((reason?: unknown) => void)[] = [];
    const fetcher = ((input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1;
      const face = GOOGLE_FONT_CATALOG.find((entry) => entry.url === String(input));
      if (!face) return Promise.resolve(new Response(null, { status: 404 }));
      if (retrying && init?.signal) {
        return Promise.resolve(new Response(new Uint8Array(face.byteLength)));
      }
      return new Promise<Response>((_, reject) => rejectStranded.push(reject));
    }) as typeof fetch;
    const resolver = googleFonts({ fetcher, onFailure: () => {} });
    const shared = resolver({ families: ['Tinos'], defaultFamily: 'No Such Family' });
    await Promise.resolve();
    retrying = true;
    const retry = await resolver({
      families: ['Tinos'],
      defaultFamily: 'No Such Family',
      signal: new AbortController().signal,
    });
    expect(retry.sources).toHaveLength(4);
    expect(calls).toBe(8);

    for (const reject of rejectStranded) reject(new Error('late shared failure'));
    await shared;
    const cached = await resolver({ families: ['Tinos'], defaultFamily: 'No Such Family' });
    expect(cached.sources).toHaveLength(4);
    expect(calls).toBe(8);
  });

  test('the process cache evicts old successful faces under its byte and entry ceilings', async () => {
    const { fetcher, requested } = fakeFetcher();
    const resolver = googleFonts({ fetcher, onFailure: () => {} });
    const families = GOOGLE_FONT_FAMILIES.filter(
      (family) => family !== 'Tinos' && family !== 'Century Gothic'
    ).slice(0, 17);
    const request = (wanted: readonly string[]) =>
      resolver({ families: wanted, defaultFamily: 'No Such Family' });

    await request(['Tinos']);
    const tinosUrls = new Set(
      GOOGLE_FONT_CATALOG.filter((face) => face.family === 'Tinos').map((face) => face.url)
    );
    await request(families);
    await request(['Tinos']);
    expect(requested.filter((url) => tinosUrls.has(url))).toHaveLength(8);
  });
});
