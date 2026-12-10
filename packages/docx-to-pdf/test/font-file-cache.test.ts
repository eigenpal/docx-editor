/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { afterAll, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFontFileCache, derivedOnce } from '../src/font-file-cache.ts';

const dir = mkdtempSync(join(tmpdir(), 'font-file-cache-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function fontFile(name: string, size: number, fill: number): string {
  const path = join(dir, name);
  writeFileSync(path, new Uint8Array(size).fill(fill));
  return path;
}

test('a file read twice returns the same bytes and keeps what was derived from them', async () => {
  const cache = createFontFileCache(1024);
  const path = fontFile('a.ttf', 100, 1);
  const first = await cache.read(path);
  let calls = 0;
  expect(derivedOnce(first, 'hash', () => ++calls)).toBe(1);
  const second = await cache.read(path);
  expect(second).toBe(first);
  expect(derivedOnce(second, 'hash', () => ++calls)).toBe(1);
  expect(cache.size).toBe(100);
});

test('a file that changes on disk is read again', async () => {
  const cache = createFontFileCache(1024);
  const path = fontFile('b.ttf', 100, 1);
  const first = await cache.read(path);
  writeFileSync(path, new Uint8Array(120).fill(2));
  utimesSync(path, new Date(), new Date(Date.now() + 5000));
  const second = await cache.read(path);
  expect(second).not.toBe(first);
  expect(second.bytes[0]).toBe(2);
  expect(cache.size).toBe(120);
});

test('the least recently used files leave when the budget is full', async () => {
  const cache = createFontFileCache(250);
  const a = fontFile('c.ttf', 100, 1);
  const b = fontFile('d.ttf', 100, 2);
  const c = fontFile('e.ttf', 100, 3);
  const keptA = await cache.read(a);
  await cache.read(b);
  await cache.read(a);
  await cache.read(c);
  expect(cache.size).toBe(200);
  // `a` was used after `b`, so `b` left.
  expect(await cache.read(a)).toBe(keptA);
  const big = fontFile('f.ttf', 300, 4);
  const read = await cache.read(big);
  // A file larger than the budget is read but not kept.
  expect(read.bytes.byteLength).toBe(300);
  expect(cache.size).toBe(200);
});

test('concurrent requests share one font buffer and charge its size once', async () => {
  const size = 4 * 1024 * 1024;
  const path = fontFile('shared.ttf', size, 1);
  const cache = createFontFileCache(size);
  const files = await Promise.all(Array.from({ length: 8 }, () => cache.read(path)));
  for (const file of files) expect(file).toBe(files[0]!);
  expect(cache.size).toBe(size);
  await cache.read(fontFile('replacement.ttf', size, 2));
  expect(cache.size).toBe(size);
});

function afterReadStarts(signal: AbortSignal, action: () => void): void {
  const subscribe = signal.addEventListener.bind(signal);
  spyOn(signal, 'addEventListener').mockImplementation((...args: Parameters<typeof subscribe>) => {
    subscribe(...args);
    queueMicrotask(action);
  });
}

test('one cancelled reader does not cancel another reader of the same file', async () => {
  const path = fontFile('cancelled.ttf', 8 * 1024 * 1024, 3);
  const cache = createFontFileCache();
  const controller = new AbortController();
  const reason = new Error('cancelled');
  afterReadStarts(controller.signal, () => controller.abort(reason));
  const survivor = cache.read(path);
  const cancelled = cache.read(path, controller.signal);
  await expect(cancelled).rejects.toBe(reason);
  const file = await survivor;
  expect(file.bytes[0]).toBe(3);
  expect(await cache.read(path)).toBe(file);
  expect(cache.size).toBe(file.bytes.length);
});

test('clearing the cache during a read prevents stale insertion', async () => {
  const path = fontFile('clear.ttf', 1024, 7);
  const cache = createFontFileCache();
  const controller = new AbortController();
  afterReadStarts(controller.signal, () => cache.clear());
  const first = await cache.read(path, controller.signal);
  expect(first.bytes[0]).toBe(7);
  expect(cache.size).toBe(0);
  expect(await cache.read(path)).not.toBe(first);
  expect(cache.size).toBe(first.bytes.length);
});

test('clearing before the file stat completes prevents stale insertion', async () => {
  const path = fontFile('clear-before-open.ttf', 100, 4);
  const cache = createFontFileCache();
  const read = cache.read(path);
  cache.clear();
  expect((await read).bytes[0]).toBe(4);
  expect(cache.size).toBe(0);
});

test('a later request can retry after the last reader cancels', async () => {
  const path = fontFile('retry.ttf', 1024, 5);
  const cache = createFontFileCache();
  const controller = new AbortController();
  const reason = new Error('cancelled');
  afterReadStarts(controller.signal, () => controller.abort(reason));
  await expect(cache.read(path, controller.signal)).rejects.toBe(reason);
  expect(cache.size).toBe(0);
  const file = await cache.read(path);
  expect(file.bytes[0]).toBe(5);
  expect(cache.size).toBe(file.bytes.length);
});
