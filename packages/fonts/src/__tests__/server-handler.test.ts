// `@docx-editor.dev/fonts/server`: the request handler's path checks, methods, headers,
// single flight, upstream limits, failure memory, and store verification.

import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { GOOGLE_CJK_FACES } from '../google-cjk.ts';
import { GOOGLE_FONT_CATALOG } from '../google-catalog.generated.ts';
import { googleFontFiles } from '../google-files.ts';
import { FONT_ASSET_MANIFEST } from '../manifest.generated.ts';
import {
  createFontHandler,
  type FontHandlerEvent,
  type FontHandlerOptions,
  type FontStore,
} from '../server/index.ts';

afterEach(() => setSystemTime());

const carlito = googleFontFiles({ families: ['Carlito'] });
const regular = carlito.find((file) => file.weight === 400 && file.style === 'normal')!;
const assetByHash = new Map(FONT_ASSET_MANIFEST.map((entry) => [entry.hash, entry.file]));
const realBytes = (hash: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(readFileSync(new URL(`../../assets/${assetByHash.get(hash)!}`, import.meta.url)));
const hashByUrl = new Map(
  [...GOOGLE_FONT_CATALOG, ...GOOGLE_CJK_FACES].map((face) => [face.url, face.hash])
);

type Serve = (hash: string, init: RequestInit | undefined) => Promise<Response>;

/** The pinned upstream, with the package's own copies of the Carlito files. */
function upstream(serve: Serve = (hash) => Promise.resolve(new Response(realBytes(hash)))) {
  const requests: { url: string; init: RequestInit | undefined }[] = [];
  const fetcher = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, init });
    const hash = hashByUrl.get(url);
    return hash ? serve(hash, init) : Promise.resolve(new Response(null, { status: 404 }));
  }) as typeof fetch;
  return { fetcher, requests };
}

function handler(options: FontHandlerOptions = {}) {
  const events: FontHandlerEvent[] = [];
  const server = upstream();
  const handle = createFontHandler({
    fetch: server.fetcher,
    ...options,
    onEvent: (event) => events.push(event),
  });
  return { handle, events, requests: server.requests };
}

const get = (path: string, init?: RequestInit) => new Request(`https://app.example${path}`, init);

describe('paths', () => {
  test('serves a catalog key, and ignores the query string', async () => {
    const { handle, events } = handler();
    const response = await handle(get(`/api/fonts/${regular.key}?v=2`));
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(realBytes(regular.hash));
    expect(response.headers.get('content-type')).toBe('font/ttf');
    expect(response.headers.get('content-length')).toBe(String(regular.byteLength));
    expect(response.headers.get('etag')).toBe(`"${regular.key.slice(0, 64)}"`);
    expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(events.map((event) => event.code)).toEqual(['fetched', 'served']);
  });

  test('every other path is 404, with no upstream request and no request data in events', async () => {
    const { handle, events, requests } = handler({ allow: ['Carlito'] });
    const otherFamily = googleFontFiles({ families: ['Caladea'] })[0]!.key;
    const japanese = googleFontFiles({ cjk: true, families: ['Noto Sans JP'] })[0]!.key;
    const paths = [
      `/fonts/..%2f${regular.key}`,
      `/fonts/%2e%2e%2f${regular.key}`,
      `/fonts/${regular.key}%00`,
      `/fonts/%00`,
      `/fonts/${regular.key.toUpperCase()}`,
      `/fonts/${regular.key.slice(0, 64).toUpperCase()}.ttf`,
      `/fonts/${regular.key}/extra`,
      `/fonts/${regular.key}/`,
      `/fonts/?key=${regular.key}`,
      `/fonts/x?${regular.key}`,
      `/fonts/${regular.key.slice(0, 64)}.woff2`,
      `/fonts/${'0'.repeat(64)}.ttf`,
      `/fonts/${otherFamily}`,
      `/fonts/${japanese}`,
      '/fonts/',
    ];
    for (const path of paths) {
      const response = await handle(get(path));
      expect({ path, status: response.status }).toEqual({ path, status: 404 });
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
    expect(requests).toEqual([]);
    for (const event of events) {
      expect(event.code).toBe('notInCatalog');
      if (event.key !== undefined) expect(event.key).toMatch(/^[0-9a-f]{64}\.(?:ttf|otf)$/);
    }
    expect(JSON.stringify(events)).not.toContain('%');
  });

  test('cjk adds the regional faces, fetched from their pinned upstream URLs', async () => {
    const server = upstream(() => Promise.resolve(new Response(null, { status: 503 })));
    const japanese = googleFontFiles({ cjk: true, families: ['Noto Sans JP'] })[0]!;
    const handle = createFontHandler({ cjk: true, fetch: server.fetcher });
    expect((await handle(get(`/fonts/${japanese.key}`))).status).toBe(502);
    expect(server.requests.map((request) => request.url)).toEqual([
      GOOGLE_CJK_FACES.find((face) => face.family === 'Noto Sans JP')!.url,
    ]);
  });
});

describe('methods and caching', () => {
  test('only GET and HEAD; other methods get 405 with Allow', async () => {
    const { handle } = handler();
    for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH']) {
      const response = await handle(get(`/fonts/${regular.key}`, { method }));
      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe('GET, HEAD');
    }
    const head = await handle(get(`/fonts/${regular.key}`, { method: 'HEAD' }));
    expect(head.status).toBe(200);
    expect(head.headers.get('content-length')).toBe(String(regular.byteLength));
    expect((await head.arrayBuffer()).byteLength).toBe(0);
  });

  test('a matching If-None-Match answers 304 with no body and no upstream request', async () => {
    const { handle, requests } = handler();
    const etag = `"${regular.key.slice(0, 64)}"`;
    for (const value of [etag, `W/${etag}`, `"other", ${etag}`, '*']) {
      const response = await handle(
        get(`/fonts/${regular.key}`, { headers: { 'if-none-match': value } })
      );
      expect(response.status).toBe(304);
      expect(response.headers.get('etag')).toBe(etag);
      expect(await response.text()).toBe('');
    }
    expect(requests).toEqual([]);
    const stale = await handle(
      get(`/fonts/${regular.key}`, { headers: { 'if-none-match': '"other"' } })
    );
    expect(stale.status).toBe(200);
  });

  test('cacheControl replaces the default', async () => {
    const { handle } = handler({ cacheControl: 'private, max-age=60' });
    const response = await handle(get(`/fonts/${regular.key}`));
    expect(response.headers.get('cache-control')).toBe('private, max-age=60');
  });
});

describe('upstream', () => {
  test('50 parallel requests for one file make one upstream request', async () => {
    const { handle, requests } = handler();
    const responses = await Promise.all(
      Array.from({ length: 50 }, () => handle(get(`/fonts/${regular.key}`)))
    );
    expect(responses.every((response) => response.status === 200)).toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.init?.redirect).toBe('error');
    // Stored now: a later request makes none.
    await handle(get(`/fonts/${regular.key}`));
    expect(requests).toHaveLength(1);
  });

  test('at most four downloads run at once', async () => {
    let running = 0;
    let peak = 0;
    const server = upstream(async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return new Response(null, { status: 503 });
    });
    const handle = createFontHandler({ fetch: server.fetcher });
    const keys = googleFontFiles().slice(0, 12);
    await Promise.all(keys.map((file) => handle(get(`/fonts/${file.key}`))));
    expect(server.requests).toHaveLength(12);
    expect(peak).toBe(4);
  });

  test('an oversized body, a wrong digest, a redirect, and a timeout each answer 502 and store nothing', async () => {
    const cases: { serve: Serve; code: FontHandlerEvent['code'] }[] = [
      {
        serve: (hash) =>
          Promise.resolve(new Response(new Uint8Array(realBytes(hash).byteLength + 1))),
        code: 'hashMismatch',
      },
      {
        serve: (hash) => Promise.resolve(new Response(new Uint8Array(realBytes(hash).byteLength))),
        code: 'hashMismatch',
      },
      {
        serve: (_hash, init) =>
          init?.redirect === 'error'
            ? Promise.reject(new TypeError('unexpected redirect'))
            : Promise.resolve(Response.redirect('https://elsewhere.example/font.ttf')),
        code: 'upstreamFailed',
      },
      {
        serve: (_hash, init) =>
          new Promise((_resolve, reject) =>
            init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))
          ),
        code: 'upstreamFailed',
      },
    ];
    for (const { serve, code } of cases) {
      const events: FontHandlerEvent[] = [];
      const puts: string[] = [];
      const store: FontStore = {
        get: async () => undefined,
        put: async (key) => void puts.push(key),
      };
      const handle = createFontHandler({
        fetch: upstream(serve).fetcher,
        store,
        timeoutMs: 50,
        onEvent: (event) => events.push(event),
      });
      const response = await handle(get(`/fonts/${regular.key}`));
      expect(response.status).toBe(502);
      expect(events.map((event) => event.code)).toEqual([code]);
      expect(puts).toEqual([]);
    }
  });

  test('a failure is remembered for 30 seconds', async () => {
    let fail = true;
    const server = upstream((hash) =>
      Promise.resolve(fail ? new Response(null, { status: 500 }) : new Response(realBytes(hash)))
    );
    const events: FontHandlerEvent[] = [];
    const handle = createFontHandler({
      fetch: server.fetcher,
      onEvent: (event) => events.push(event),
    });
    const start = Date.now();
    setSystemTime(start);
    expect((await handle(get(`/fonts/${regular.key}`))).status).toBe(502);
    expect(events[0]).toEqual({ code: 'upstreamFailed', key: regular.key, status: 500 });
    fail = false;
    setSystemTime(start + 29_000);
    expect((await handle(get(`/fonts/${regular.key}`))).status).toBe(502);
    expect(server.requests).toHaveLength(1);
    setSystemTime(start + 31_000);
    expect((await handle(get(`/fonts/${regular.key}`))).status).toBe(200);
    expect(server.requests).toHaveLength(2);
  });

  test('upstream false serves the store only', async () => {
    const { handle, requests, events } = handler({ upstream: false });
    expect((await handle(get(`/fonts/${regular.key}`))).status).toBe(404);
    expect(requests).toEqual([]);
    expect(events).toEqual([{ code: 'notInCatalog', key: regular.key, status: 404 }]);
  });
});

describe('store', () => {
  test('a stored file that does not match its key is deleted and fetched again', async () => {
    const files = new Map<string, Uint8Array>([[regular.key, new Uint8Array(regular.byteLength)]]);
    const deleted: string[] = [];
    const store: FontStore = {
      get: async (key) => files.get(key),
      put: async (key, bytes) => void files.set(key, bytes),
      delete: async (key) => {
        deleted.push(key);
        files.delete(key);
      },
    };
    const { handle, events, requests } = handler({ store });
    const response = await handle(get(`/fonts/${regular.key}`));
    expect(response.status).toBe(200);
    expect(deleted).toEqual([regular.key]);
    expect(requests).toHaveLength(1);
    expect(files.get(regular.key)).toEqual(realBytes(regular.hash));
    expect(events.map((event) => event.code)).toEqual(['hashMismatch', 'fetched', 'served']);
  });

  test('a valid stored file is served with no upstream request', async () => {
    let reads = 0;
    const store: FontStore = {
      get: async (key) => {
        reads += 1;
        return key === regular.key ? realBytes(regular.hash) : undefined;
      },
      put: async () => {},
    };
    const { handle, requests } = handler({ store, upstream: false });
    for (let index = 0; index < 3; index += 1) {
      expect((await handle(get(`/fonts/${regular.key}`))).status).toBe(200);
    }
    expect(reads).toBe(3);
    expect(requests).toEqual([]);
  });

  test('a store that throws reports storeFailed and the file is still served', async () => {
    const store: FontStore = {
      get: async () => {
        throw new Error('disk gone');
      },
      put: async () => {
        throw new Error('disk gone');
      },
    };
    const { handle, events } = handler({ store });
    expect((await handle(get(`/fonts/${regular.key}`))).status).toBe(200);
    expect(events.map((event) => event.code)).toEqual([
      'storeFailed',
      'fetched',
      'storeFailed',
      'served',
    ]);
  });

  test('an observer that throws never changes a response', async () => {
    const handle = createFontHandler({
      fetch: upstream().fetcher,
      onEvent: () => {
        throw new Error('observer');
      },
    });
    expect((await handle(get(`/fonts/${regular.key}`))).status).toBe(200);
  });
});
