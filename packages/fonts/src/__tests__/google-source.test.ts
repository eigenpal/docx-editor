// `googleFonts({ source })`: catalog files from the host's own server.
//
// Pins the contract a host builds a server on: content-addressed keys, the URL a source
// produces, the request options it sends, strict mode (no request to the public CDN), and the
// digest check that keeps a wrong file out of the byte cache.

import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'bun:test';
import { GOOGLE_CJK_FACES } from '../google-cjk.ts';
import {
  GOOGLE_FONT_CATALOG,
  googleFontFiles,
  googleFonts,
  type GoogleFontLoadFailure,
  type GoogleFontsOptions,
} from '../google-fonts.ts';
import { FONT_ASSET_MANIFEST } from '../manifest.generated.ts';

const KEY = /^[0-9a-f]{64}\.(?:ttf|otf)$/;

/** Real bytes by digest: the catalog's Carlito and Caladea files are packaged assets too. */
const realBytes = new Map(
  FONT_ASSET_MANIFEST.map((entry) => [
    entry.hash.slice('sha256:'.length),
    () => new Uint8Array(readFileSync(new URL(`../../assets/${entry.file}`, import.meta.url))),
  ])
);

interface Recorded {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

/**
 * A server for `/fonts/<key>`. It answers real bytes when the package ships the file, zero
 * bytes of the right size otherwise, and 404 for any other path.
 */
function fontServer(options: { readonly corrupt?: boolean } = {}): {
  readonly fetcher: typeof fetch;
  readonly requests: Recorded[];
} {
  const requests: Recorded[] = [];
  const byKey = new Map(googleFontFiles({ cjk: true }).map((file) => [file.key, file]));
  const fetcher = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, init });
    const key = url.split('?')[0]!.split('/').pop()!;
    const file = byKey.get(key);
    if (!file) return Promise.resolve(new Response(null, { status: 404 }));
    const real = options.corrupt ? undefined : realBytes.get(key.slice(0, 64));
    return Promise.resolve(new Response(real ? real() : new Uint8Array(file.byteLength)));
  }) as typeof fetch;
  return { fetcher, requests };
}

const resolve = (
  families: readonly string[],
  options: GoogleFontsOptions & { readonly fetcher: typeof fetch }
) => {
  const failures: GoogleFontLoadFailure[] = [];
  const result = googleFonts({ onFailure: (failure) => failures.push(failure), ...options })({
    families,
    defaultFamily: 'No Such Family',
  });
  return result.then((fragment) => ({ fragment, failures }));
};

const carlito = googleFontFiles({ families: ['Carlito'] });

describe('catalog keys', () => {
  test('every catalog and CJK file has a unique key derived from its digest', () => {
    const files = googleFontFiles({ cjk: true });
    expect(files).toHaveLength(GOOGLE_FONT_CATALOG.length + GOOGLE_CJK_FACES.length);
    expect(new Set(files.map((file) => file.key)).size).toBe(files.length);
    for (const file of files) {
      expect(file.key).toMatch(KEY);
      expect(`sha256:${file.key.slice(0, 64)}`).toBe(file.hash);
    }
    const cjk = googleFontFiles({ cjk: true, families: ['Noto Sans JP'] });
    expect(cjk).toHaveLength(1);
    expect(cjk[0]!.key.endsWith('.otf')).toBe(true);
    expect(carlito.every((file) => file.key.endsWith('.ttf'))).toBe(true);
  });

  test('googleFontFiles filters by serving family, in any case, and leaves CJK out by default', () => {
    expect(googleFontFiles()).toHaveLength(GOOGLE_FONT_CATALOG.length);
    expect(googleFontFiles({ families: ['noto sans jp'] })).toHaveLength(0);
    const files = googleFontFiles({ families: [' carlito', 'CALADEA'] });
    expect(files).toHaveLength(8);
    expect(new Set(files.map((file) => file.family))).toEqual(new Set(['Carlito', 'Caladea']));
    // A document name is not a serving name: Calibri lists nothing.
    expect(googleFontFiles({ families: ['Calibri'] })).toHaveLength(0);
  });
});

describe('source', () => {
  test('a string source requests `<base>/<key>` and never the CDN', async () => {
    const server = fontServer();
    const { fragment, failures } = await resolve(['Calibri'], {
      fetcher: server.fetcher,
      source: '/fonts/',
    });
    expect(failures).toEqual([]);
    expect(fragment.sources).toHaveLength(4);
    expect(server.requests.map((request) => request.url).sort()).toEqual(
      carlito.map((file) => `/fonts/${file.key}`).sort()
    );
    expect(server.requests.every((request) => request.init?.credentials === 'same-origin')).toBe(
      true
    );
  });

  test('a URL source keeps its query string after the key', async () => {
    const server = fontServer();
    await resolve(['Carlito'], {
      fetcher: server.fetcher,
      source: new URL('https://app.example/static/fonts?v=2'),
    });
    expect(server.requests.map((request) => request.url).sort()).toEqual(
      carlito.map((file) => `https://app.example/static/fonts/${file.key}?v=2`).sort()
    );
  });

  test('a base with no path keeps the key relative to the page, not at the origin root', async () => {
    const server = fontServer();
    await resolve(['Carlito'], { fetcher: server.fetcher, source: '?v=2' });
    expect(server.requests.map((request) => request.url).sort()).toEqual(
      carlito.map((file) => `${file.key}?v=2`).sort()
    );
  });

  test('a url function builds each URL from the file record', async () => {
    const server = fontServer();
    const seen: string[] = [];
    await resolve(['Carlito'], {
      fetcher: server.fetcher,
      source: {
        baseUrl: '/ignored',
        url: (file) => {
          seen.push(`${file.family} ${file.weight} ${file.style}`);
          return `/api/fonts/${file.key}`;
        },
      },
    });
    expect(seen.sort()).toEqual([
      'Carlito 400 italic',
      'Carlito 400 normal',
      'Carlito 700 italic',
      'Carlito 700 normal',
    ]);
    expect(server.requests.every((request) => request.url.startsWith('/api/fonts/'))).toBe(true);
  });

  test('a headers function runs once per request, with the credentials mode', async () => {
    const server = fontServer();
    let calls = 0;
    await resolve(['Carlito'], {
      fetcher: server.fetcher,
      source: {
        baseUrl: '/fonts',
        credentials: 'include',
        headers: async () => ({ authorization: `Bearer token-${++calls}` }),
      },
    });
    expect(calls).toBe(4);
    const tokens = server.requests.map(
      (request) => (request.init?.headers as Record<string, string>).authorization
    );
    expect(new Set(tokens).size).toBe(4);
    expect(server.requests.every((request) => request.init?.credentials === 'include')).toBe(true);
  });

  test('fixed headers go with each request', async () => {
    const server = fontServer();
    await resolve(['Carlito'], {
      fetcher: server.fetcher,
      source: { baseUrl: '/fonts', headers: { 'x-tenant': 'a' } },
    });
    expect(
      server.requests.every(
        (request) => (request.init?.headers as Record<string, string>)['x-tenant'] === 'a'
      )
    ).toBe(true);
  });

  test('a source with neither baseUrl nor url is refused when the resolver is created', () => {
    expect(() => googleFonts({ source: {} })).toThrow(TypeError);
    expect(() => googleFonts({ source: '' })).toThrow(TypeError);
  });
});

describe('strict mode', () => {
  test('a failed file is a failed face, with no request to the CDN host', async () => {
    const requests: string[] = [];
    const fetcher = ((input: RequestInfo | URL) => {
      requests.push(String(input));
      return Promise.resolve(new Response('not found', { status: 404 }));
    }) as typeof fetch;
    const { fragment, failures } = await resolve(['Calibri', 'MS Mincho', 'Century Gothic'], {
      fetcher,
      source: '/fonts',
      cjk: { loading: 'wait' },
    });
    expect(fragment.sources.filter((source) => source.id.startsWith('google-fonts:'))).toEqual([]);
    const catalogFailures = failures.filter((failure) => failure.url.startsWith('/fonts/'));
    // Four Carlito faces and the Japanese face.
    expect(catalogFailures).toHaveLength(5);
    for (const failure of catalogFailures) {
      expect(failure.code).toBe('loadFailed');
      expect(failure.status).toBe(404);
    }
    const hosts = requests.map((url) => new URL(url, 'http://page.test').hostname);
    // Relative and data URLs only: no request leaves the page origin.
    expect(hosts.filter((host) => host !== 'page.test' && host !== '')).toEqual([]);
    expect(requests.some((url) => url.startsWith('https:'))).toBe(false);
    expect(requests.filter((url) => url.startsWith('/fonts/'))).toHaveLength(5);
  });

  test('CJK faces load from the source too', async () => {
    const server = fontServer();
    await resolve(['SimSun'], { fetcher: server.fetcher, source: '/fonts', cjk: true }).then(
      ({ fragment }) => fragment.deferred
    );
    const chinese = googleFontFiles({ cjk: true, families: ['Noto Sans SC'] })[0]!;
    expect(server.requests.map((request) => request.url)).toEqual([`/fonts/${chinese.key}`]);
  });
});

describe('digest check', () => {
  test('a wrong body of the right size reports hashMismatch and is not cached', async () => {
    const corrupt = fontServer({ corrupt: true });
    const first = await resolve(['Carlito'], { fetcher: corrupt.fetcher, source: '/fonts' });
    expect(first.fragment.sources).toEqual([]);
    expect(first.failures).toHaveLength(4);
    for (const failure of first.failures) {
      expect(failure.code).toBe('hashMismatch');
      expect(failure.status).toBeUndefined();
      expect(failure.diagnostic).toContain('unexpected digest');
    }
    // The same transport asks again: nothing wrong was cached.
    const second = await resolve(['Carlito'], { fetcher: corrupt.fetcher, source: '/fonts' });
    expect(second.failures).toHaveLength(4);
    expect(corrupt.requests).toHaveLength(8);
  });

  test('a wrong size reports hashMismatch', async () => {
    const fetcher = (() => Promise.resolve(new Response('<html>'))) as unknown as typeof fetch;
    const { failures } = await resolve(['Carlito'], { fetcher, source: '/fonts' });
    expect(failures.map((failure) => failure.code)).toEqual([
      'hashMismatch',
      'hashMismatch',
      'hashMismatch',
      'hashMismatch',
    ]);
  });

  test('verified bytes are cached by digest and reused for the next document', async () => {
    const server = fontServer();
    const first = await resolve(['Carlito'], { fetcher: server.fetcher, source: '/fonts' });
    expect(first.fragment.sources.map((source) => source.hash).sort()).toEqual(
      carlito.map((file) => file.hash).sort()
    );
    // Another resolver on the same transport: no second request.
    await resolve(['Calibri'], { fetcher: server.fetcher, source: '/other' });
    expect(server.requests).toHaveLength(4);
  });

  test('a network error reports loadFailed without a status', async () => {
    const fetcher = (() => Promise.reject(new TypeError('offline'))) as unknown as typeof fetch;
    const { failures } = await resolve(['Carlito'], { fetcher, source: '/fonts' });
    expect(failures).toHaveLength(4);
    expect(failures[0]).toMatchObject({ code: 'loadFailed', diagnostic: 'offline' });
    expect(failures[0]!.status).toBeUndefined();
  });
});
