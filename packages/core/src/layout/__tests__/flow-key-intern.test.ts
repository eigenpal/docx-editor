import { expect, test } from 'bun:test';
import { keepNextFlowKeys } from '../pagination-keeps.ts';
import { extendedFlowKey, keepChainDigest, withFlowKeyIntern } from '../flow-key-intern.ts';

// The memo only changes which string object answers; every answer must equal the plain
// concatenation, inside a pass, across passes, and outside any pass.
test('extended flow keys equal their concatenation across passes', () => {
  const extend = () => [
    extendedFlowKey('a', '~mk~', '1.'),
    extendedFlowKey('a', '~ls~', '1.'),
    extendedFlowKey('b', '~mk~', '1.'),
    extendedFlowKey('a', '~mk~', '2.'),
  ];
  const expected = ['a~mk~1.', 'a~ls~1.', 'b~mk~1.', 'a~mk~2.'];
  const first = withFlowKeyIntern(undefined, extend);
  expect(first.result).toEqual(expected);
  const second = withFlowKeyIntern(first.intern, () => [
    ...extend(),
    extendedFlowKey('c', '~cs~', '10'),
  ]);
  expect(second.result).toEqual([...expected, 'c~cs~10']);
  // A pass keeps only what it used: the next pass forgets a key this one did not ask for.
  const third = withFlowKeyIntern(second.intern, () => extendedFlowKey('a', '~mk~', '1.'));
  expect(third.result).toBe('a~mk~1.');
  expect([...third.intern.keys()]).toEqual(['~mk~']);
  expect([...third.intern.get('~mk~')!.keys()]).toEqual(['a']);
  expect(extendedFlowKey('a', '~mk~', '1.')).toBe('a~mk~1.');
});

test('a nested pass restores the outer memo', () => {
  const outer = withFlowKeyIntern(undefined, () => {
    withFlowKeyIntern(undefined, () => extendedFlowKey('inner', '~lbg', ''));
    return extendedFlowKey('outer', '~lbg', '');
  });
  expect(outer.result).toBe('outer~lbg');
  expect([...outer.intern.get('~lbg')!.keys()]).toEqual(['outer']);
});

test('a long keep chain reuses exact inputs for one pass and invalidates every affected head', () => {
  const keys = ['a', 'b'.repeat(300), 'c'.repeat(320), 'tail'];
  const fold = () => keepNextFlowKeys(keys, (i) => i < 3);
  const first = withFlowKeyIntern(undefined, fold);
  expect(first.result).toEqual(fold());
  const second = withFlowKeyIntern(first.intern, fold);
  expect(second.result).toEqual(first.result);
  keys[3] = 'other';
  const third = withFlowKeyIntern(second.intern, fold);
  expect(third.result).toEqual(fold());
  for (let i = 0; i < 3; i++) expect(third.result[i]).not.toBe(first.result[i]!);
});

test('keep digests charge only misses and forget unused inputs', () => {
  let calls = 0;
  class CountingEncoder extends TextEncoder {
    override encode(input?: string) {
      calls++;
      return super.encode(input);
    }
  }
  const encoder = new CountingEncoder();
  const value = 'a'.repeat(256) + '😀';
  const hash = () => keepChainDigest(value, encoder);
  const first = withFlowKeyIntern(undefined, () => [hash(), hash()]);
  expect(calls).toBe(1);
  const second = withFlowKeyIntern(first.intern, hash);
  expect(second.result).toBe(first.result[0]!);
  expect(calls).toBe(1);
  const skipped = withFlowKeyIntern(second.intern, () => keepChainDigest('short', encoder));
  expect(skipped.result).toBe('short');
  expect(withFlowKeyIntern(skipped.intern, hash).result).toBe(second.result);
  expect(calls).toBe(2);
  expect(hash()).toBe(second.result);
  expect(calls).toBe(3);
});

test('a pass shares the previous answer for a key with one value', () => {
  const extend = () => [extendedFlowKey('a', '~mk~', '1.'), extendedFlowKey('b', '~ls~', '0,0')];
  const first = withFlowKeyIntern(undefined, extend);
  const second = withFlowKeyIntern(first.intern, extend);
  expect(second.result).toEqual(['a~mk~1.', 'b~ls~0,0']);
  // The same slot object: a typing pass allocates nothing for an unchanged list paragraph.
  expect(second.intern.get('~mk~')!.get('a')).toBe(first.intern.get('~mk~')!.get('a'));
  expect(second.intern.get('~ls~')!.get('b')).toBe(first.intern.get('~ls~')!.get('b'));
});

test('a second value in a pass leaves the previous memo unchanged', () => {
  const first = withFlowKeyIntern(undefined, () => extendedFlowKey('a', '~mk~', '1.'));
  const slot = first.intern.get('~mk~')!.get('a');
  const second = withFlowKeyIntern(first.intern, () => [
    extendedFlowKey('a', '~mk~', '1.'),
    extendedFlowKey('a', '~mk~', '2.'),
    extendedFlowKey('a', '~mk~', '1.'),
  ]);
  expect(second.result).toEqual(['a~mk~1.', 'a~mk~2.', 'a~mk~1.']);
  expect(first.intern.get('~mk~')!.get('a')).toBe(slot);
  expect(second.intern.get('~mk~')!.get('a')).not.toBe(slot);
  // Many values for one base key, such as identical empty list items, stay exact.
  const markers = Array.from({ length: 500 }, (_, index) => `${index + 1}.`);
  const many = () => markers.map((marker) => extendedFlowKey('empty', '~mk~', marker));
  const third = withFlowKeyIntern(second.intern, many);
  expect(third.result).toEqual(markers.map((marker) => 'empty~mk~' + marker));
  expect(withFlowKeyIntern(third.intern, many).result).toEqual(third.result);
});
