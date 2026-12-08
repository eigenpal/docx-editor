/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A whole-document format change decodes every run several times in one edit. The decode
// cache has to keep a document's runs across those reads, and still read each paragraph's
// IDs against that paragraph.

import { describe, expect, test } from 'bun:test';
import { decodeAttributes } from '../document/paragraph-text.ts';
import { DEFAULT_DOCUMENT_LIMITS, type DocumentLimits } from '../document/limits.ts';

const RUN = { r: JSON.stringify({ i: 'r1', n: 'w:r' }) };

function freshLimits(): DocumentLimits {
  // The cache is per limits object, so each test starts with an empty one.
  return Object.freeze({ ...DEFAULT_DOCUMENT_LIMITS });
}

describe('decoded attribute cache', () => {
  test('one attribute set decodes once per paragraph, and differently in each', () => {
    const limits = freshLimits();
    const first = decodeAttributes(RUN, limits, 'p1');
    expect(decodeAttributes({ ...RUN }, limits, 'p1')).toBe(first);
    const other = decodeAttributes(RUN, limits, 'p2');
    expect(other).not.toBe(first);
    expect(other).toEqual(decodeAttributes(RUN, freshLimits(), 'p2'));
  });

  test('an entry still in use survives a full generation of other entries', () => {
    const limits = freshLimits();
    const kept = decodeAttributes(RUN, limits, 'kept');
    // More distinct paragraphs than one generation holds: the old cache cleared itself here.
    for (let at = 0; at < 40_000; at += 1) decodeAttributes(RUN, limits, `p${at}`);
    expect(decodeAttributes(RUN, limits, 'kept')).toBe(kept);
  });
});
