// The face cache counts the bytes of a face once across its variation instances.

import { describe, expect, test } from 'bun:test';
import { HarfBuzzFaceCache, faceOfCacheKey, type FaceCacheEvent } from '../harfbuzz-face-cache.ts';

const entry = (identity: string, byteLength = 100) => ({ identity, byteLength });

describe('HarfBuzzFaceCache', () => {
  test('a cache key names its face without the instance', () => {
    expect(faceOfCacheKey('abc#0')).toBe('abc#0');
    expect(faceOfCacheKey('abc#0@wght=700')).toBe('abc#0');
  });

  test('instances of one face count its bytes once', () => {
    const cache = new HarfBuzzFaceCache(8, 150, undefined);
    cache.admit(entry('a#0@wght=400'));
    cache.admit(entry('a#0@wght=700'));
    expect(cache.bytes).toBe(100);
    expect(cache.hit('a#0@wght=400')).toBeDefined();
    expect(cache.hit('a#0@wght=700')).toBeDefined();
    expect(cache.sibling('a#0')?.identity).toBe('a#0@wght=400');
  });

  test('the bytes leave the budget with the last instance', () => {
    const events: FaceCacheEvent[] = [];
    const cache = new HarfBuzzFaceCache(2, 1000, (event) => events.push(event));
    cache.admit(entry('a#0@wght=400'));
    cache.admit(entry('a#0@wght=700'));
    // The entry cap evicts the oldest instance; the other still holds the bytes.
    cache.admit(entry('b#0', 50));
    expect(cache.bytes).toBe(150);
    cache.admit(entry('c#0', 50));
    expect(cache.bytes).toBe(100);
    expect(
      events.filter((event) => event.kind === 'evicted').map((event) => event.identity)
    ).toEqual(['a#0@wght=400', 'a#0@wght=700']);
  });

  test('a face over the budget is not cached, but is reported', () => {
    const events: FaceCacheEvent[] = [];
    const cache = new HarfBuzzFaceCache(8, 50, (event) => events.push(event));
    cache.admit(entry('big#0'));
    expect(cache.bytes).toBe(0);
    expect(cache.hit('big#0')).toBeUndefined();
    expect(events).toEqual([{ kind: 'created', identity: 'big#0' }]);
  });
});
