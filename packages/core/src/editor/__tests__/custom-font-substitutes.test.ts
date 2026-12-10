import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { customFonts } from '../custom-fonts.ts';
import type { FontUrlSource } from '../load-fonts.ts';
import { composeFontOrigins } from '../font-resolver.ts';

const bytes = new Uint8Array(
  readFileSync(new URL('../../layout/__tests__/fixtures/fonts/DejaVuSans.ttf', import.meta.url))
);
const source = (family = 'Brand Sans', weight = 400): FontUrlSource => ({
  url: `/fonts/${family}-${weight}.ttf`,
  family,
  weight,
  style: 'normal',
});
let originalCaches: PropertyDescriptor | undefined;
beforeEach(() => {
  originalCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: undefined });
});
afterEach(() => {
  if (originalCaches) Object.defineProperty(globalThis, 'caches', originalCaches);
  else Reflect.deleteProperty(globalThis, 'caches');
  mock.restore();
});

const fetching = () =>
  mock(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(bytes.slice()));

test('a substituted document family loads the nearest listed face and maps each used face onto it', async () => {
  const fetcher = fetching();
  const resolve = customFonts({
    sources: [source(), source('Brand Sans', 700)],
    substitute: { calibri: 'brand sans', Corbel: { family: 'Brand Sans', match: 'similar' } },
    fetcher: fetcher as typeof fetch,
  });
  const result = await resolve({
    families: ['Corbel'],
    defaultFamily: 'Calibri',
    faces: [
      { family: 'Calibri', weight: 400, style: 'normal' },
      { family: 'Corbel', weight: 700, style: 'italic' },
    ],
  });
  // Only the listed families are offered: a substitute does not add a picker entry.
  expect(result.supportedFamilies).toEqual(['Brand Sans']);
  expect(fetcher.mock.calls.map(([url]) => url).sort()).toEqual([
    '/fonts/Brand Sans-400.ttf',
    '/fonts/Brand Sans-700.ttf',
  ]);
  expect(result.substitutions).toEqual([
    {
      from: { family: 'Calibri', weight: 400, style: 'normal' },
      to: { family: 'Brand Sans', weight: 400, style: 'normal' },
    },
    {
      from: { family: 'Corbel', weight: 700, style: 'italic' },
      to: { family: 'Brand Sans', weight: 700, style: 'normal' },
      match: 'similar',
    },
  ]);
});

test('composition keeps the match of each substitution', async () => {
  const resolve = customFonts({
    sources: [source()],
    substitute: { Corbel: { family: 'Brand Sans', match: 'coverage' } },
    fetcher: fetching() as unknown as typeof fetch,
  });
  const composed = await composeFontOrigins([resolve], {
    families: ['Corbel'],
    defaultFamily: 'Corbel',
  });
  // Without a face list, as an export asks, each static face of Corbel maps onto the nearest
  // listed face, where the editor maps it too.
  expect(composed?.substitutions).toEqual(
    (
      [
        [400, 'normal'],
        [400, 'italic'],
        [700, 'normal'],
        [700, 'italic'],
      ] as const
    ).map(([weight, style]) => ({
      from: { family: 'Corbel', weight, style },
      to: { family: 'Brand Sans', weight: 400, style: 'normal' },
      match: 'coverage',
    }))
  );
});

test('a face that an earlier origin paints gets no substitution and no download', async () => {
  const fetcher = fetching();
  const resolve = customFonts({
    sources: [source()],
    substitute: { Calibri: 'Brand Sans' },
    fetcher: fetcher as typeof fetch,
  });
  const result = await resolve({
    families: [],
    defaultFamily: 'Calibri',
    faces: [{ family: 'Calibri', weight: 400, style: 'normal' }],
    resolvedFaces: [{ family: 'Calibri', weight: 400, style: 'normal' }],
  });
  expect(fetcher).not.toHaveBeenCalled();
  expect(result.substitutions).toBeUndefined();
});

test('a substitute whose face failed to load maps nothing onto it', async () => {
  const resolve = customFonts({
    sources: [source()],
    substitute: { Calibri: 'Brand Sans' },
    fetcher: (async () => new Response('', { status: 404 })) as unknown as typeof fetch,
    onFailure: () => {},
  });
  const result = await resolve({ families: [], defaultFamily: 'Calibri' });
  expect(result.failures).toHaveLength(1);
  expect(result.substitutions).toBeUndefined();
});

test('a file-derived family name such as __proto__ is an ordinary key', async () => {
  const resolve = customFonts({
    sources: [source()],
    substitute: { Calibri: 'Brand Sans' },
    fetcher: fetching() as unknown as typeof fetch,
  });
  const result = await resolve({ families: ['__proto__', 'constructor'], defaultFamily: 'x' });
  expect(result.sources).toHaveLength(0);
  expect(result.substitutions).toBeUndefined();
});

test('an invalid substitute entry throws a TypeError when the resolver is created', () => {
  const sources = [source()];
  expect(() => customFonts({ sources, substitute: { Calibri: 'Unlisted Sans' } })).toThrow(
    /substitute\["Calibri"\] names "Unlisted Sans", which `sources` does not list/
  );
  expect(() =>
    customFonts({
      sources,
      substitute: { Calibri: { family: 'Brand Sans', match: 'close' as never } },
    })
  ).toThrow(TypeError);
  expect(() => customFonts({ sources, substitute: { Calibri: '' } })).toThrow(TypeError);
  expect(() => customFonts({ sources, substitute: { Calibri: 7 as never } })).toThrow(TypeError);
  expect(() => customFonts({ sources, substitute: 'Calibri' as never })).toThrow(TypeError);
  expect(() => customFonts({ sources, substitute: ['Brand Sans'] as never })).toThrow(TypeError);
  // An entry left undefined is no entry.
  expect(() =>
    customFonts({ sources, substitute: { Calibri: undefined as unknown as string } })
  ).not.toThrow();
});

test('on a server, a failed face warns how to fix its URL', async () => {
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Reflect.deleteProperty(globalThis, 'document');
  const warn = mock((..._args: unknown[]) => {});
  const originalWarn = console.warn;
  console.warn = warn;
  try {
    const failing = mock(async () => new Response(null, { status: 404 }));
    const load = async (url: string, fetcher?: typeof fetch) => {
      warn.mockClear();
      await customFonts({
        sources: [{ url, family: 'Brand Sans', weight: 400, style: 'normal' }],
        ...(fetcher ? { fetcher } : {}),
      })({ families: ['Brand Sans'], defaultFamily: 'Brand Sans' });
      return warn.mock.calls.map((call) => call.join(' ')).join('\n');
    };
    expect(await load('fonts/Brand.ttf', failing as typeof fetch)).toContain(
      'a source url must be absolute'
    );
    expect(await load('file:///fonts/Brand.ttf', failing as typeof fetch)).toContain(
      'outside the `trustedRoot`'
    );
  } finally {
    console.warn = originalWarn;
    if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor);
  }
});
