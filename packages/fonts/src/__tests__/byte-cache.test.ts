import { expect, test } from 'bun:test';
import { fetchFontFile } from '../byte-cache.ts';

const file = {
  source: 'packaged',
  url: 'file:///example.ttf',
  hash: 'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  byteLength: 3,
} as const;

test('font admission checks only the returned byte range and still rejects a wrong digest', async () => {
  const data = new Uint8Array([0, 97, 98, 99, 0]);
  const fetcher = (async () => ({
    ok: true,
    bytes: async () => data.subarray(1, 4),
  })) as unknown as typeof fetch;
  await expect(fetchFontFile(file, fetcher)).resolves.toEqual(new Uint8Array([97, 98, 99]));
  await expect(fetchFontFile({ ...file, hash: 'sha256:wrong' }, fetcher)).rejects.toMatchObject({
    code: 'hashMismatch',
  });
});

test('a fetcher without bytes() still serves packaged fonts', async () => {
  const fetcher = (async () => ({
    ok: true,
    arrayBuffer: async () => new Uint8Array([97, 98, 99]).buffer,
  })) as unknown as typeof fetch;
  await expect(fetchFontFile(file, fetcher)).resolves.toEqual(new Uint8Array([97, 98, 99]));
});
