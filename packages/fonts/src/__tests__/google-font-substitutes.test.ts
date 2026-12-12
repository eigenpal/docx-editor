// The `substitute` option of `googleFonts()`: the object form with a `match`, `null` to turn a
// built-in substitute off, and the checks on each entry.

import { afterAll, afterEach, beforeAll, expect, spyOn, test } from 'bun:test';
import { GOOGLE_FONT_CATALOG, googleFonts } from '../google-fonts.ts';
import { setFontDigestCheckForTests } from '../byte-cache.ts';

// The fake serves zero bytes of the catalogued size, so the digest check is off in this file.
beforeAll(() => setFontDigestCheckForTests(false));
afterAll(() => setFontDigestCheckForTests(true));

let warn: ReturnType<typeof spyOn> | undefined;
afterEach(() => warn?.mockRestore());

function fakeFetcher(): { fetcher: typeof fetch; requested: string[] } {
  const requested: string[] = [];
  const fetcher = ((input: RequestInfo | URL) => {
    const url = String(input);
    requested.push(url);
    const face = GOOGLE_FONT_CATALOG.find((entry) => entry.url === url);
    if (!face) return Promise.resolve(new Response(null, { status: 404 }));
    return Promise.resolve(new Response(new Uint8Array(face.byteLength)));
  }) as typeof fetch;
  return { fetcher, requested };
}

const regular = (family: string) => [{ family, weight: 400, style: 'normal' as const }];

async function resolveOne(family: string, options: Parameters<typeof googleFonts>[0] = {}) {
  const { fetcher, requested } = fakeFetcher();
  const fragment = await googleFonts({ ...options, fetcher, onFailure: () => {} })({
    families: [family],
    defaultFamily: 'No Such Family',
    faces: regular(family),
  });
  return { fragment, requested };
}

test('a table substitute of similar widths carries its match, and a metric one does not', async () => {
  const corbel = await resolveOne('Corbel');
  expect(corbel.fragment.substitutions).toEqual([
    {
      from: { family: 'Corbel', weight: 400, style: 'normal' },
      to: { family: 'Carlito', weight: 400, style: 'normal' },
      match: 'similar',
    },
  ]);
  const georgia = await resolveOne('Georgia');
  expect(georgia.fragment.substitutions).toEqual([
    {
      from: { family: 'Georgia', weight: 400, style: 'normal' },
      to: { family: 'Gelasio', weight: 400, style: 'normal' },
    },
  ]);
});

test('an object entry names the catalog family and its match', async () => {
  const { fragment } = await resolveOne('tahoma', {
    substitute: { Tahoma: { family: 'Open Sans', match: 'similar' } },
  });
  expect(fragment.substitutions).toEqual([
    {
      from: { family: 'tahoma', weight: 400, style: 'normal' },
      to: { family: 'Open Sans', weight: 400, style: 'normal' },
      match: 'similar',
    },
  ]);
  expect(fragment.supportedFamilies).toContain('Tahoma');
});

test('a family name alone means metric and replaces the table substitute', async () => {
  const { fragment } = await resolveOne('Corbel', { substitute: { Corbel: 'Lato' } });
  expect(fragment.substitutions).toEqual([
    {
      from: { family: 'Corbel', weight: 400, style: 'normal' },
      to: { family: 'Lato', weight: 400, style: 'normal' },
    },
  ]);
});

test('null turns a built-in substitute off, including a packaged one', async () => {
  for (const family of ['Corbel', 'Century Gothic', 'Calibri']) {
    const { fragment, requested } = await resolveOne(family, {
      substitute: { [family.toUpperCase()]: null },
    });
    expect(requested).toEqual([]);
    expect(fragment.sources).toEqual([]);
    expect(fragment.substitutions).toEqual([]);
    expect(fragment.supportedFamilies).not.toContain(family);
  }
});

test('an invalid entry throws a TypeError when the resolver is created', () => {
  expect(() => googleFonts({ substitute: { Calibri: '' } })).toThrow(TypeError);
  expect(() => googleFonts({ substitute: { Calibri: 7 as never } })).toThrow(TypeError);
  expect(() =>
    googleFonts({ substitute: { Calibri: { family: 'Carlito', match: 'close' as never } } })
  ).toThrow(/substitute\["Calibri"\] must be a family name, null, or \{ family, match \}/);
  expect(() => googleFonts({ substitute: 'Calibri' as never })).toThrow(TypeError);
  expect(() => googleFonts({ substitute: ['Carlito'] as never })).toThrow(TypeError);
  // The message shows the value, so a typo is easy to find.
  expect(() =>
    googleFonts({ substitute: { Calibri: { family: 'Carlito', match: 'simliar' as never } } })
  ).toThrow(/got \{"family":"Carlito","match":"simliar"\}/);
});

test('a family that the catalog does not list warns once and loads nothing', async () => {
  warn = spyOn(console, 'warn').mockImplementation(() => {});
  const { fragment, requested } = await resolveOne('Tahoma', {
    substitute: { Tahoma: 'No Such Catalog Family' },
  });
  expect(warn).toHaveBeenCalledTimes(1);
  expect(String(warn.mock.calls[0]?.[0])).toContain('"No Such Catalog Family"');
  expect(requested).toEqual([]);
  expect(fragment.substitutions).toEqual([]);
  expect(fragment.supportedFamilies).not.toContain('Tahoma');
});
