// `@docx-editor.dev/fonts/server/node`: the directory store, the mirror, and its command.

import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';
import { googleFontFiles } from '../google-files.ts';
import { GOOGLE_FONT_CATALOG } from '../google-catalog.generated.ts';
import { FONT_ASSET_MANIFEST } from '../manifest.generated.ts';
import { runCli } from '../server/cli.ts';
import { createFontHandler } from '../server/index.ts';
import {
  directoryFontStore,
  localEmojiFonts,
  mirrorFonts,
  prepareEmojiFonts,
} from '../server/node.ts';

const directories: string[] = [];
const scratch = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'fonts-mirror-'));
  directories.push(directory);
  return directory;
};
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

/** Carlito's catalog files are packaged assets too, so the tests have their real bytes. */
const carlito = googleFontFiles({ families: ['Carlito'] });
const assetByHash = new Map(FONT_ASSET_MANIFEST.map((entry) => [entry.hash, entry.file]));
const realBytes = (hash: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(readFileSync(new URL(`../../assets/${assetByHash.get(hash)!}`, import.meta.url)));
const upstreamHash = new Map(GOOGLE_FONT_CATALOG.map((face) => [face.url, face.hash]));

/** The pinned upstream, served from the package's own copies of the Carlito files. */
function upstream(serve: (hash: string) => Response = (hash) => new Response(realBytes(hash))): {
  readonly fetcher: typeof fetch;
  readonly requests: { url: string; init?: RequestInit }[];
} {
  const requests: { url: string; init?: RequestInit }[] = [];
  const fetcher = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, init });
    const hash = upstreamHash.get(url);
    return Promise.resolve(hash ? serve(hash) : new Response(null, { status: 404 }));
  }) as typeof fetch;
  return { fetcher, requests };
}

const silent = (fetcher: typeof fetch) => {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      stdout: (text: string) => out.push(text),
      stderr: (text: string) => err.push(text),
      fetch: fetcher,
    },
    out,
    err,
  };
};

describe('directoryFontStore', () => {
  test('round-trips a file under its key and leaves no temporary file', async () => {
    const directory = join(scratch(), 'nested');
    const store = directoryFontStore(directory);
    const key = carlito[0]!.key;
    expect(await store.get(key)).toBeUndefined();
    await store.put(key, new Uint8Array([1, 2, 3]));
    await store.put(key, new Uint8Array([4, 5]));
    expect(await store.get(key)).toEqual(new Uint8Array([4, 5]));
    expect(readdirSync(directory)).toEqual([key]);
    await store.delete!(key);
    expect(await store.get(key)).toBeUndefined();
  });

  test('never joins a value that is not a key', async () => {
    const directory = scratch();
    writeFileSync(join(directory, 'secret.ttf'), 'x');
    const store = directoryFontStore(join(directory, 'fonts'));
    for (const key of ['../secret.ttf', '..%2fsecret.ttf', `${'A'.repeat(64)}.ttf`, 'a/b.ttf']) {
      expect(await store.get(key)).toBeUndefined();
      await expect(store.put(key, new Uint8Array(1))).rejects.toThrow(TypeError);
    }
    await store.delete!('../secret.ttf');
    expect(readFileSync(join(directory, 'secret.ttf'), 'utf8')).toBe('x');
  });
});

describe('directoryFontStore open', () => {
  test('streams a file in chunks with its size, and answers undefined for a missing key', async () => {
    const directory = scratch();
    const store = directoryFontStore(directory);
    const key = carlito[0]!.key;
    expect(await store.open!(key)).toBeUndefined();
    expect(await store.open!('../secret.ttf')).toBeUndefined();
    const bytes = new Uint8Array(200_000).map((_, index) => index % 251);
    await store.put(key, bytes);
    const file = (await store.open!(key))!;
    expect(file.byteLength).toBe(bytes.byteLength);
    const chunks: Uint8Array[] = [];
    const reader = file.body.getReader();
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      chunks.push(next.value);
    }
    expect(Math.max(...chunks.map((chunk) => chunk.byteLength))).toBeLessThanOrEqual(64 * 1024);
    expect(new Uint8Array(Buffer.concat(chunks))).toEqual(bytes);
    // A cancelled stream releases the file.
    const cancelled = (await store.open!(key))!;
    await cancelled.body.cancel();
  });

  test('a handler over a mirrored directory reads each file once, then streams it', async () => {
    const directory = scratch();
    await mirrorFonts({ directory, families: ['Carlito'], fetch: upstream().fetcher });
    const store = directoryFontStore(directory);
    let reads = 0;
    let opens = 0;
    const counted = {
      ...store,
      get: (key: string) => ((reads += 1), store.get(key)),
      open: (key: string) => ((opens += 1), store.open!(key)),
    };
    const handle = createFontHandler({ store: counted, upstream: false, allow: ['Carlito'] });
    const file = carlito[0]!;
    for (let index = 0; index < 4; index += 1) {
      const response = await handle(new Request(`https://app.example/fonts/${file.key}`));
      expect(response.status).toBe(200);
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(realBytes(file.hash));
    }
    expect(reads).toBe(1);
    expect(opens).toBe(3);
  });

  test('the first write removes temporary files that a stopped process left behind', async () => {
    const directory = scratch();
    const key = carlito[0]!.key;
    const stale = `${key}.4242.0123456789ab.tmp`;
    const fresh = `${key}.4243.0123456789ab.tmp`;
    const unrelated = 'notes.tmp';
    for (const name of [stale, fresh, unrelated]) writeFileSync(join(directory, name), 'x');
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(join(directory, stale), old, old);
    await directoryFontStore(directory).put(key, new Uint8Array([1]));
    expect(readdirSync(directory).sort()).toEqual([key, fresh, unrelated].sort());
  });
});

describe('mirrorFonts', () => {
  test('downloads verified files once; a second run downloads nothing', async () => {
    const directory = scratch();
    const server = upstream();
    const first = await mirrorFonts({ directory, families: ['Carlito'], fetch: server.fetcher });
    expect(first).toMatchObject({ total: 4, present: 0, ok: true, failed: [], invalid: [] });
    expect(first.downloaded).toEqual(carlito.map((file) => file.key).sort());
    expect(readdirSync(directory).sort()).toEqual(carlito.map((file) => file.key).sort());
    for (const file of carlito) {
      expect(new Uint8Array(readFileSync(join(directory, file.key)))).toEqual(realBytes(file.hash));
    }
    expect(server.requests.every((request) => request.init?.redirect === 'error')).toBe(true);

    const second = await mirrorFonts({ directory, families: ['Carlito'], fetch: server.fetcher });
    expect(second).toMatchObject({ total: 4, present: 4, downloaded: [], ok: true });
    expect(server.requests).toHaveLength(4);
  });

  test('replaces a file whose bytes do not match its key', async () => {
    const directory = scratch();
    const server = upstream();
    const key = carlito[1]!.key;
    writeFileSync(join(directory, key), new Uint8Array(carlito[1]!.byteLength));
    const report = await mirrorFonts({ directory, families: ['Carlito'], fetch: server.fetcher });
    expect(report.invalid).toEqual([key]);
    expect(report.downloaded).toContain(key);
    expect(report.ok).toBe(true);
    expect(new Uint8Array(readFileSync(join(directory, key)))).toEqual(realBytes(carlito[1]!.hash));
  });

  test('writes nothing for a download of the wrong digest, size, or status', async () => {
    for (const serve of [
      (hash: string) => new Response(new Uint8Array(realBytes(hash).byteLength)),
      (hash: string) => new Response(new Uint8Array(realBytes(hash).byteLength + 10)),
      () => new Response('oops', { status: 503 }),
    ]) {
      const directory = scratch();
      const report = await mirrorFonts({
        directory,
        families: ['Carlito'],
        fetch: upstream(serve).fetcher,
      });
      expect(report.ok).toBe(false);
      expect(report.failed).toHaveLength(4);
      expect(report.downloaded).toEqual([]);
      expect(readdirSync(directory)).toEqual([]);
    }
  });

  test('a file that cannot be read is a failed entry, and the run continues', async () => {
    const directory = scratch();
    const unreadable = carlito[0]!.key;
    // A directory under the key's name: reading it fails with EISDIR.
    mkdirSync(join(directory, unreadable));
    const report = await mirrorFonts({
      directory,
      families: ['Carlito'],
      fetch: upstream().fetcher,
    });
    expect(report.ok).toBe(false);
    expect(report.failed).toHaveLength(1);
    expect(report.failed[0]!.key).toBe(unreadable);
    expect(report.failed[0]!.diagnostic).toStartWith('cannot read:');
    expect(report.downloaded).toHaveLength(3);
  });

  test('a run removes stale temporary files, even when every file is present', async () => {
    const directory = scratch();
    await mirrorFonts({ directory, families: ['Carlito'], fetch: upstream().fetcher });
    const stale = `${carlito[0]!.key}.4242.0123456789ab.tmp`;
    writeFileSync(join(directory, stale), 'x');
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(join(directory, stale), old, old);
    const checked = await mirrorFonts({ directory, families: ['Carlito'], check: true });
    expect(checked.ok).toBe(true);
    expect(readdirSync(directory)).toContain(stale);
    const report = await mirrorFonts({
      directory,
      families: ['Carlito'],
      fetch: upstream().fetcher,
    });
    expect(report).toMatchObject({ present: 4, ok: true });
    expect(readdirSync(directory)).not.toContain(stale);
  });

  test('an invalid concurrency or an unknown family throws before any request', async () => {
    const server = upstream();
    for (const concurrency of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(
        mirrorFonts({ directory: scratch(), concurrency, fetch: server.fetcher })
      ).rejects.toThrow(RangeError);
    }
    await expect(
      mirrorFonts({ directory: scratch(), families: ['Carlito', 'Calday'], fetch: server.fetcher })
    ).rejects.toThrow('Unknown font family: Calday.');
    expect(server.requests).toEqual([]);
  });

  test('check reports missing and invalid files and downloads nothing', async () => {
    const directory = scratch();
    const server = upstream();
    writeFileSync(join(directory, carlito[0]!.key), 'stale');
    const report = await mirrorFonts({
      directory,
      families: ['Carlito'],
      check: true,
      fetch: server.fetcher,
    });
    expect(report.ok).toBe(false);
    expect(report.invalid).toEqual([carlito[0]!.key]);
    expect(report.missing).toHaveLength(3);
    expect(server.requests).toEqual([]);
  });
});

describe('docx-editor-fonts', () => {
  test('mirror then --check exits 0; --check on an empty directory exits 1', async () => {
    const directory = scratch();
    const server = upstream();
    const empty = silent(server.fetcher);
    expect(await runCli(['mirror', directory, '--families', 'Carlito', '--check'], empty.io)).toBe(
      1
    );
    expect(empty.err.join('')).toContain('missing');
    expect(server.requests).toEqual([]);

    const run = silent(server.fetcher);
    expect(await runCli(['mirror', directory, '--families', 'Carlito'], run.io)).toBe(0);
    expect(run.out.join('')).toContain('4 of 4 files');

    const check = silent(server.fetcher);
    expect(await runCli(['mirror', directory, '--families=Carlito', '--check'], check.io)).toBe(0);
    expect(check.out.join('')).toContain('4 of 4 files valid');
  });

  test('a usage error exits 2', async () => {
    const { io, err } = silent(upstream().fetcher);
    expect(await runCli([], io)).toBe(2);
    expect(await runCli(['copy', 'x'], io)).toBe(2);
    expect(await runCli(['mirror', scratch(), '--concurrency', '0'], io)).toBe(2);
    expect(await runCli(['mirror', scratch(), '--bogus'], io)).toBe(2);
    expect(await runCli(['mirror', scratch(), '--families', ' , '], io)).toBe(2);
    expect(err.join('')).toContain('Usage: docx-editor-fonts mirror');
    const help = silent(upstream().fetcher);
    expect(await runCli(['--help'], help.io)).toBe(0);
    expect(help.out.join('')).toContain('npx -p @docx-editor.dev/fonts docx-editor-fonts mirror');
  });

  test('an unknown family among known ones exits 2, names it, and downloads nothing', async () => {
    const directory = scratch();
    const server = upstream();
    const run = silent(server.fetcher);
    expect(await runCli(['mirror', directory, '--families', 'Carlito,Calday'], run.io)).toBe(2);
    expect(run.err.join('')).toContain('Unknown font family: Calday.');
    expect(server.requests).toEqual([]);
    expect(readdirSync(directory)).toEqual([]);

    const regional = silent(server.fetcher);
    expect(await runCli(['mirror', directory, '--families', 'Noto Sans JP'], regional.io)).toBe(2);
    expect(regional.err.join('')).toContain('Noto Sans JP needs the cjk option.');
  });
});

test('mirror emoji once, check offline and reuse verified files across exports', async () => {
  const directory = scratch();
  const families = ['Twemoji Mozilla', 'Noto Emoji'];
  let downloads = 0;
  const fetcher = (async (input: RequestInfo | URL) => {
    downloads++;
    const file = String(input).split('/').pop()!;
    return new Response(
      new Uint8Array(readFileSync(new URL(`../../test/emoji/${file}`, import.meta.url)))
    );
  }) as typeof fetch;
  const options = { directory, families, fetch: fetcher };
  const local = await prepareEmojiFonts(directory, { fetch: fetcher });
  const files = readdirSync(directory).filter((file) => file.endsWith('.ttf'));
  expect(files).toHaveLength(2);
  await prepareEmojiFonts(directory, { fetch: fetcher });
  const notices = join(directory, 'EMOJI-NOTICES.txt');
  const text = readFileSync(notices, 'utf8');
  expect(text).toContain('Copyright 2013 Google LLC');
  expect(text).toContain('Copyright 2016-2018, Mozilla Foundation');
  expect(text).toContain('Copyright 2019 Twitter, Inc and other contributors');
  expect(text).toContain('EigenPal added ligatures');
  expect(text).toContain('Attribution 4.0 International');
  expect(text).toContain('Apache License');
  const cli = silent(fetcher);
  const argv = ['mirror', directory, '--emoji-only'];
  writeFileSync(notices, 'incomplete');
  expect((await mirrorFonts({ ...options, check: true })).invalid).toEqual(['EMOJI-NOTICES.txt']);
  rmSync(notices);
  mkdirSync(notices);
  expect((await mirrorFonts(options)).failed[0]?.key).toBe('EMOJI-NOTICES.txt');
  rmSync(notices, { recursive: true });
  expect(await runCli([...argv, '--check'], cli.io)).toBe(1);
  expect(cli.err.join('')).toContain('EMOJI-NOTICES.txt');
  expect(await runCli(argv, cli.io)).toBe(0);
  expect(readFileSync(notices, 'utf8')).toBe(text);
  expect(await runCli([...argv, '--check'], cli.io)).toBe(0);
  expect(await runCli([...argv, '--cjk'], cli.io)).toBe(2);
  expect((await mirrorFonts(options)).present).toBe(2);
  expect((await mirrorFonts({ ...options, check: true })).ok).toBe(true);
  expect(downloads).toBe(2);
  const request = { families, defaultFamily: 'Arial' };
  const first = await local(request);
  expect(first.sources.map((face) => face.request.family)).toEqual(families);
  for (const key of files) rmSync(join(directory, key));
  const cached = await local(request);
  expect(cached.sources[0]!.bytes).toBe(first.sources[0]!.bytes);
  const empty = await localEmojiFonts(directory)(request);
  expect(empty.failures.map((failure) => failure.status)).toEqual([404, 404]);
});

test('preparation rejects a damaged download and leaves no unverified font', async () => {
  const directory = scratch();
  const fetcher = (async (_input: RequestInfo | URL) => new Response('damaged')) as typeof fetch;
  await expect(prepareEmojiFonts(directory, { fetch: fetcher })).rejects.toThrow(
    'Cannot prepare emoji fonts'
  );
  expect(readdirSync(directory)).toEqual(['EMOJI-NOTICES.txt']);
});
