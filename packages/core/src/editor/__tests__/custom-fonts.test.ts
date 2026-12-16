import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { customFonts } from '../custom-fonts.ts';
import { loadFonts, type FontUrlSource } from '../load-fonts.ts';
import { composeFontOrigins, isFontResolver } from '../font-resolver.ts';

const bytes = new Uint8Array(
  readFileSync(new URL('../../layout/__tests__/fixtures/fonts/DejaVuSans.ttf', import.meta.url))
);
const source = (family = 'Acme Sans', weight = 400): FontUrlSource => ({
  url: `/fonts/${family}-${weight}.ttf`,
  family,
  weight,
  style: 'normal',
});
const request = { families: ['Acme Sans'], defaultFamily: 'Calibri' };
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

function fetching() {
  const fetcher = mock(
    async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(bytes.slice())
  );
  return fetcher;
}

test('construction is lazy, and documents that do not use a listed family download nothing', async () => {
  const fetcher = fetching();
  const resolve = customFonts({ sources: [source()], fetcher: fetcher as typeof fetch });
  expect(isFontResolver(resolve)).toBe(true);
  expect(fetcher).not.toHaveBeenCalled();
  const blank = await resolve({ families: [], defaultFamily: 'Calibri' });
  expect(blank).toEqual({ supportedFamilies: ['Acme Sans'], sources: [], failures: [] });
  expect(
    (await resolve({ families: ['Unlisted'], defaultFamily: 'Unlisted' })).sources
  ).toHaveLength(0);
  expect(fetcher).not.toHaveBeenCalled();
});

test('a document that uses one of several listed families downloads only the faces its text uses', async () => {
  const fetcher = fetching();
  const families = ['Acme Sans', 'Acme Serif', 'Acme Mono', 'Acme Script'];
  const resolve = customFonts({
    sources: families.flatMap((family) => [source(family), source(family, 700)]),
    fetcher: fetcher as typeof fetch,
  });
  const result = await resolve({
    families: ['Acme Serif'],
    defaultFamily: 'Calibri',
    faces: [{ family: 'Acme Serif', weight: 400, style: 'normal' }],
  });
  expect(result.supportedFamilies).toEqual(families);
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['/fonts/Acme Serif-400.ttf']);

  // A later request, such as a picked family or a bold edit, downloads that face then.
  const later = await resolve({
    families: ['Acme Mono'],
    defaultFamily: 'Calibri',
    faces: [
      { family: 'Acme Mono', weight: 700, style: 'normal' },
      { family: 'Acme Serif', weight: 700, style: 'normal' },
    ],
    resolvedFaces: [{ family: 'Acme Serif', weight: 400, style: 'normal' }],
  });
  expect(later.sources.map((s) => `${s.request.family} ${s.request.weight}`)).toEqual([
    'Acme Mono 700',
    'Acme Serif 700',
  ]);
  expect(fetcher).toHaveBeenCalledTimes(3);
});

test('without face details, every listed face of the requested and default families downloads', async () => {
  const fetcher = fetching();
  const resolve = customFonts({
    sources: [source(), source('Acme Sans', 700), source('Acme Serif'), source('Acme Mono')],
    fetcher: fetcher as typeof fetch,
  });
  await resolve({ families: ['acme sans'], defaultFamily: 'Acme Mono' });
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
    '/fonts/Acme Sans-400.ttf',
    '/fonts/Acme Sans-700.ttf',
    '/fonts/Acme Mono-400.ttf',
  ]);
});

test('a requested face without an exact listed face downloads the face the editor measures instead', async () => {
  const fetcher = fetching();
  const italic = (weight: number) => ({
    ...source('Acme Sans', weight),
    style: 'italic' as const,
    url: `/fonts/Acme Sans-${weight}i.ttf`,
  });
  const resolve = customFonts({
    sources: [source('Acme Sans', 300), source('Acme Sans', 700), italic(400), italic(600)],
    fetcher: fetcher as typeof fetch,
  });
  // For regular text, weight 300 precedes weight 700 in the same style.
  await resolve({ ...request, faces: [{ family: 'Acme Sans', weight: 400, style: 'normal' }] });
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['/fonts/Acme Sans-300.ttf']);
  fetcher.mockClear();
  // A bold italic request takes the available semibold italic face.
  await resolve({ ...request, faces: [{ family: 'Acme Sans', weight: 700, style: 'italic' }] });
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['/fonts/Acme Sans-600i.ttf']);

  // A family with no 400 or 700 face loads its nearest weight, so paint has its glyphs.
  fetcher.mockClear();
  await customFonts({
    sources: [source('Acme Thin', 100), source('Acme Thin', 300)],
    fetcher: fetcher as typeof fetch,
  })({ ...request, faces: [{ family: 'Acme Thin', weight: 400, style: 'normal' }] });
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['/fonts/Acme Thin-300.ttf']);

  // A face that an earlier origin paints needs no stand-in.
  fetcher.mockClear();
  await resolve({
    ...request,
    faces: [{ family: 'Acme Sans', weight: 700, style: 'normal' }],
    resolvedFaces: [{ family: 'Acme Sans', weight: 700, style: 'normal' }],
  });
  expect(fetcher).not.toHaveBeenCalled();
});

test('matches case-insensitively and skips only previously supplied faces', async () => {
  const fetcher = fetching();
  const resolve = customFonts({
    sources: [source(), source('Acme Sans', 700)],
    fetcher: fetcher as typeof fetch,
  });
  const result = await resolve({
    families: [' acme SANS ', '../../untrusted'],
    defaultFamily: 'Unknown',
    resolvedFaces: [{ family: 'ACME SANS', weight: 400, style: 'normal' }],
  });
  expect(result.sources.map((s) => s.request.weight)).toEqual([700]);
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['/fonts/Acme Sans-700.ttf']);
});

test('retains valid fonts, reports typed failures, and honours hash and byte limits', async () => {
  const onFailure = mock(() => {});
  const fetcher = fetching();
  const resolve = customFonts({
    sources: [source(), { ...source('Acme Sans', 700), hash: 'sha256:wrong' }],
    fetcher: fetcher as typeof fetch,
    onFailure,
  });
  const result = await resolve(request);
  expect(result.sources).toHaveLength(1);
  expect(result.failures[0]!.reason).toBe('hashMismatch');
  expect(onFailure).toHaveBeenCalledWith(result.failures[0]);
  const limited = await customFonts({
    sources: [source()],
    fetcher: fetcher as typeof fetch,
    maxFontBytes: 1,
    onFailure,
  })(request);
  expect(limited.sources).toHaveLength(0);
  expect(limited.failures[0]!.reason).toBe('overLimit');
});

test('warns by default for unavailable faces without rejecting the resolver', async () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  const result = await customFonts({
    sources: [source()],
    fetcher: (async () => new Response(null, { status: 404 })) as typeof fetch,
  })(request);
  expect(result.failures[0]!.reason).toBe('httpError');
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn.mock.calls[0]![0]).toContain('Acme Sans');
});

test('composes first-wins and lets later origins provide missing weights', async () => {
  const first = fetching();
  const second = fetching();
  const result = await composeFontOrigins(
    [
      customFonts({ sources: [source()], fetcher: first as typeof fetch }),
      customFonts({
        sources: [source(), source('Acme Sans', 700)],
        fetcher: second as typeof fetch,
      }),
    ],
    request
  );
  expect(result!.sources!.map((s) => s.request.weight)).toEqual([400, 700]);
  expect(first).toHaveBeenCalledTimes(1);
  expect(second.mock.calls.map(([url]) => url)).toEqual(['/fonts/Acme Sans-700.ttf']);
});

test('pre-aborted resolution does no work or reporting', async () => {
  const controller = new AbortController();
  const reason = new Error('document closed');
  controller.abort(reason);
  const fetcher = fetching();
  const onFailure = mock(() => {});
  const resolve = customFonts({ sources: [source()], fetcher: fetcher as typeof fetch, onFailure });
  await expect(resolve({ ...request, signal: controller.signal })).rejects.toBe(reason);
  await expect(
    loadFonts({ sources: [source()], fetcher: fetcher as typeof fetch, signal: controller.signal })
  ).rejects.toBe(reason);
  expect(fetcher).not.toHaveBeenCalled();
  expect(onFailure).not.toHaveBeenCalled();
});

test('passes cancellation to fetch without reporting a network failure', async () => {
  const controller = new AbortController();
  const reason = new Error('document changed');
  const onFailure = mock(() => {});
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  const fetcher = mock(async (_url: RequestInfo | URL, init?: RequestInit) => {
    expect(init!.signal).toBe(controller.signal);
    controller.abort(reason);
    throw reason;
  });
  await expect(
    customFonts({ sources: [source()], fetcher: fetcher as typeof fetch, onFailure })({
      ...request,
      signal: controller.signal,
    })
  ).rejects.toBe(reason);
  expect(onFailure).not.toHaveBeenCalled();
  expect(warn).not.toHaveBeenCalled();
});

test('cancellation during body reads preserves the original abort reason', async () => {
  const controller = new AbortController();
  const reason = new Error('body cancelled');
  const onFailure = mock(() => {});
  const fetcher = (async () => ({
    ok: true,
    async arrayBuffer() {
      controller.abort(reason);
      return bytes.slice().buffer;
    },
  })) as unknown as typeof fetch;
  await expect(
    customFonts({ sources: [source()], fetcher, onFailure })({
      ...request,
      signal: controller.signal,
    })
  ).rejects.toBe(reason);
  expect(onFailure).not.toHaveBeenCalled();
});

test('browser cache reuse does not download the same company face twice', async () => {
  const entries = new Map<string, Response>();
  const open = mock(async () => ({
    async match(url: string) {
      return entries.get(url)?.clone();
    },
    async put(url: string, value: Response) {
      entries.set(url, value);
    },
  }));
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { open } });
  const fetcher = fetching();
  const resolve = customFonts({
    sources: [source()],
    fetcher: fetcher as typeof fetch,
    cacheName: 'company-fonts-test',
  });
  expect((await resolve(request)).sources).toHaveLength(1);
  expect((await resolve(request)).sources).toHaveLength(1);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledWith('company-fonts-test');
});

test('cancellation during a cache read stops subsequent network work', async () => {
  const controller = new AbortController();
  const reason = new Error('cache cancelled');
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: {
      async open() {
        return {
          async match() {
            controller.abort(reason);
            return undefined;
          },
        };
      },
    },
  });
  const fetcher = fetching();
  const onFailure = mock(() => {});
  await expect(
    customFonts({ sources: [source()], fetcher: fetcher as typeof fetch, onFailure })({
      ...request,
      signal: controller.signal,
    })
  ).rejects.toBe(reason);
  expect(fetcher).not.toHaveBeenCalled();
  expect(onFailure).not.toHaveBeenCalled();
});

test('cancellation during cache storage suppresses completion and failure callbacks', async () => {
  const controller = new AbortController();
  const reason = new Error('cache write cancelled');
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: {
      async open() {
        return {
          async match() {
            return undefined;
          },
          async put() {
            controller.abort(reason);
          },
        };
      },
    },
  });
  const fetcher = fetching();
  const onFailure = mock(() => {});
  await expect(
    customFonts({ sources: [source()], fetcher: fetcher as typeof fetch, onFailure })({
      ...request,
      signal: controller.signal,
    })
  ).rejects.toBe(reason);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(onFailure).not.toHaveBeenCalled();
});
