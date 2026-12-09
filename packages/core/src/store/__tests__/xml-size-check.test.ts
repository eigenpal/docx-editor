// The XML byte budget counts the UTF-8 encoding of a part without allocating it. A part of at
// most a third of the budget in UTF-16 code units cannot exceed it and skips the count. Both
// branches must give the answer of the encoded length.

import { describe, expect, test } from 'bun:test';
import { checkXmlSize } from '../package/xml-reader.ts';

const fits = (xml: string, maxBytes: number): boolean => checkXmlSize(xml, { maxBytes }).ok;

describe('the XML byte budget', () => {
  test('three-byte characters at the edge of the short-string branch', () => {
    // 3 code units, 9 bytes. A budget of 9 takes the short-string branch.
    expect(fits('€€€', 9)).toBe(true);
    expect(fits('€€€', 8)).toBe(false);
    expect(checkXmlSize('€€€', { maxBytes: 8 })).toEqual({ ok: false, reason: 'too-large' });
  });

  test('surrogate pairs count four bytes', () => {
    // 4 code units, 8 bytes. A budget of 12 takes the short-string branch; 8 and 7 count.
    expect(fits('😀😀', 12)).toBe(true);
    expect(fits('😀😀', 8)).toBe(true);
    expect(fits('😀😀', 7)).toBe(false);
  });

  test('a lone surrogate counts three bytes', () => {
    // As its replacement character: a high surrogate with no pair, and a lone low one.
    expect(fits('\ud800a', 4)).toBe(true);
    expect(fits('\ud800a', 3)).toBe(false);
    expect(fits('a\udc00', 4)).toBe(true);
    expect(fits('a\udc00', 3)).toBe(false);
    expect(fits('\ud800', 3)).toBe(true);
    expect(fits('\ud800', 2)).toBe(false);
  });

  test('both branches agree with the encoded length', () => {
    const encoder = new TextEncoder();
    const pieces = ['a', 'é', '€', '😀', '\ud800', '\udc00', '<w:t>'];
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
    for (let sample = 0; sample < 400; sample += 1) {
      let xml = '';
      const length = next() % 12;
      for (let index = 0; index < length; index += 1) xml += pieces[next() % pieces.length];
      const bytes = encoder.encode(xml).length;
      for (const maxBytes of [0, bytes - 1, bytes, bytes + 1, xml.length * 3, xml.length * 3 - 1]) {
        if (maxBytes < 0) continue;
        expect(fits(xml, maxBytes)).toBe(bytes <= maxBytes);
      }
    }
  });
});
