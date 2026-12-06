// `@docx-editor.dev/fonts/server/node`: the directory store, the mirror, and its command.

import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';
import { googleFontFiles } from '../google-files.ts';
import { GOOGLE_FONT_CATALOG } from '../google-catalog.generated.ts';
import { FONT_ASSET_MANIFEST } from '../manifest.generated.ts';
import { runCli } from '../server/cli.ts';
import { directoryFontStore, mirrorFonts } from '../server/node.ts';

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

  test('a usage error exits 2 and an unknown family exits 1', async () => {
    const { io, err } = silent(upstream().fetcher);
    expect(await runCli([], io)).toBe(2);
    expect(await runCli(['copy', 'x'], io)).toBe(2);
    expect(await runCli(['mirror', scratch(), '--concurrency', '0'], io)).toBe(2);
    expect(await runCli(['mirror', scratch(), '--bogus'], io)).toBe(2);
    expect(await runCli(['mirror', scratch(), '--families', 'No Such'], io)).toBe(1);
    expect(err.join('')).toContain('Usage: docx-editor-fonts mirror');
    const help = silent(upstream().fetcher);
    expect(await runCli(['--help'], help.io)).toBe(0);
  });
});
