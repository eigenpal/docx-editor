// The records a review queue leaves out, keyed per paragraph.
//
// A tracked format change over a whole document is one item with a site in every run and a
// range in every paragraph. Building its per-paragraph keys pushed every site once per range,
// so one Select All + Bold spent seconds here. The keys stay exact for small items and stay
// linear for large ones.

import { describe, expect, test } from 'bun:test';
import { registerRevisionSiteNodeIds, type ReviewItem } from '../review-items.ts';
import { unlistedSiteIdsOf, unlistedSitesOf } from '../review-unlisted-sites.ts';

function item(id: string, paragraphs: readonly string[], sites: readonly string[]): ReviewItem {
  const value = {
    kind: 'revision',
    id,
    revisionKind: 'format',
    formattingKind: 'rPrChange',
    ranges: paragraphs.map((paragraphId) => ({
      partName: '/word/document.xml',
      start: { paragraphId, offset: 0 },
      end: { paragraphId, offset: 1 },
    })),
  } as unknown as ReviewItem;
  return registerRevisionSiteNodeIds(value, sites);
}

describe('unlistedSitesOf', () => {
  test('a small item keys each paragraph by its sorted site ids', () => {
    const result = unlistedSitesOf([item('1', ['p1', 'p2'], ['s2', 's1'])]);
    expect(result.sites).toEqual(['s2', 's1']);
    expect(result.paragraphs.get('p1')).toBe('s1\u0000s2');
    expect(result.paragraphs.get('p2')).toBe('s1\u0000s2');
    expect(result.spanning.sort()).toEqual(['p1', 'p2']);
  });

  test('a paragraph two items touch changes its key when either item changes', () => {
    const before = unlistedSitesOf([item('1', ['p1'], ['a']), item('2', ['p1'], ['b'])]);
    const after = unlistedSitesOf([item('1', ['p1'], ['a']), item('2', ['p1'], ['c'])]);
    expect(before.paragraphs.get('p1')).not.toBe(after.paragraphs.get('p1'));
    const reordered = unlistedSitesOf([item('2', ['p1'], ['b']), item('1', ['p1'], ['a'])]);
    expect(reordered.paragraphs.get('p1')).toBe(before.paragraphs.get('p1'));
  });

  test('an item over a whole long document stays linear and keys stay short', () => {
    const count = 40_000;
    const paragraphs = Array.from({ length: count }, (_, index) => `p${index}`);
    const sites = Array.from({ length: count }, (_, index) => `s${index}`);
    const began = performance.now();
    const result = unlistedSitesOf([item('1', paragraphs, sites)]);
    // Quadratic work over 40,000 sites and ranges takes minutes; linear work takes milliseconds.
    expect(performance.now() - began).toBeLessThan(2_000);
    expect(result.sites.length).toBe(count);
    const key = result.paragraphs.get('p0')!;
    expect(key.length).toBeLessThan(64);
    expect(result.paragraphs.get(`p${count - 1}`)).toBe(key);
    // One more site changes the key.
    const grown = unlistedSitesOf([item('1', paragraphs, [...sites, 'extra'])]);
    expect(grown.paragraphs.get('p0')).not.toBe(key);
  });

  test('unlistedSiteIdsOf returns the same sites without the keys', () => {
    const items = [item('1', ['p1'], ['a', 'b']), item('2', ['p2'], ['c'])];
    expect(unlistedSiteIdsOf(items)).toEqual(unlistedSitesOf(items).sites);
  });
});
