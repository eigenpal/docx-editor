import { expect, test } from 'bun:test';
import {
  DEFAULT_ZIP_LIMITS,
  readReplicaEntries,
  readZip,
  writeZip,
  ZIP_RATIO_EXEMPT_BYTES,
} from '../package/zip.ts';

test('a server replica owns the part bytes and uses the archive names', () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const entries = new Map([['/word/media/image1.png', bytes]]);
  const read = readReplicaEntries(entries, DEFAULT_ZIP_LIMITS);
  expect(read).toEqual(readZip(writeZip(entries)));
  if (!read.ok) throw Error(read.reason);
  bytes[0] = 0;
  expect(read.entries.get('/word/media/image1.png')?.[0]).toBe(1);
});

test('server replicas reject unsafe and equivalent part names', () => {
  const bytes = new Uint8Array();
  expect(() => readReplicaEntries(new Map([['/../a', bytes]]), DEFAULT_ZIP_LIMITS)).toThrow();
  expect(() =>
    readReplicaEntries(
      new Map([
        ['/a', bytes],
        ['/A', bytes],
      ]),
      DEFAULT_ZIP_LIMITS
    )
  ).toThrow();
});

test('the archive ratio still refuses an oversized expansion', () => {
  const bytes = new Uint8Array(ZIP_RATIO_EXEMPT_BYTES + 1);
  const entries = new Map([['/word/media/data.bin', bytes]]);
  const read = readReplicaEntries(entries, DEFAULT_ZIP_LIMITS);
  expect(read).toEqual(readZip(writeZip(entries)));
  expect(read).toMatchObject({ ok: false, reason: 'too-large', limit: 'zip.maxRatio' });
});

test('a large replica with mixed media respects a stricter host ratio', () => {
  const media = new Uint8Array(128 * 1024);
  let seed = 123;
  for (let i = 0; i < media.length; i++) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    media[i] = seed >>> 24;
  }
  const entries = new Map([['/word/media/image.png', media]]);
  for (let i = 0; i < 65; i++)
    entries.set('/word/media/part' + i, new Uint8Array(media.length - 1));
  expect(readReplicaEntries(entries, DEFAULT_ZIP_LIMITS).ok).toBe(true);
  const limits = { ...DEFAULT_ZIP_LIMITS, maxRatio: 2 };
  expect(readReplicaEntries(entries, limits)).toEqual(readZip(writeZip(entries), limits));
  expect(readReplicaEntries(entries, limits).ok).toBe(false);
});
