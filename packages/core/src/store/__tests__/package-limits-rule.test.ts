// One rule for host-set package budgets, a field-by-field merge with the defaults, the fixed
// budgets of a clipboard fragment, and header/footer resolution at the default caps.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPackage } from '../package/ooxml-package.ts';
import { DEFAULT_ZIP_LIMITS } from '../package/zip.ts';
import { XML_HARD_MAX_BYTES } from '../package/xml-reader.ts';
import { packageLimitsProblem, resolvePackageLimits } from '../package/package-limits.ts';
import { FRAGMENT_PACKAGE_LIMITS, readFragmentPackage } from '../package/fragment-package-read.ts';
import { resolveHeaderFooterResolutionBySection } from '../package/hf-references.ts';
import { manyHeadersPackage } from './many-headers-package.fixture.ts';

describe('packageLimitsProblem', () => {
  const invalid: readonly [string, unknown, string][] = [
    ['null', null, 'limits'],
    ['an array', [], 'limits'],
    ['NaN parts', { maxXmlParts: Number.NaN }, 'maxXmlParts'],
    ['infinite parts', { maxXmlParts: Number.POSITIVE_INFINITY }, 'maxXmlParts'],
    ['negative relationships', { maxRelationships: -1 }, 'maxRelationships'],
    ['fractional parts', { maxXmlParts: 0.5 }, 'maxXmlParts'],
    ['string parts', { maxXmlParts: '600' }, 'maxXmlParts'],
    ['zip as null', { zip: null }, 'zip'],
    ['negative entries', { zip: { maxEntries: -1 } }, 'zip.maxEntries'],
    ['unsafe total bytes', { zip: { maxTotalBytes: 2 ** 60 } }, 'zip.maxTotalBytes'],
    ['NaN ratio', { zip: { maxRatio: Number.NaN } }, 'zip.maxRatio'],
    ['xml as a number', { xml: 4 }, 'xml'],
    ['NaN xml bytes', { xml: { maxBytes: Number.NaN } }, 'xml.maxBytes'],
    ['negative elements', { xml: { maxElements: -5 } }, 'xml.maxElements'],
  ];
  for (const [name, limits, field] of invalid) {
    test(`names ${field} for ${name}, and the reader refuses it`, () => {
      expect(packageLimitsProblem(limits)).toBe(field);
      const read = readOoxmlPackage(manyHeadersPackage(1), limits as never);
      expect(read).toMatchObject({ ok: false, reason: 'invalid-limits' });
    });
  }

  test('accepts zero, a fractional ratio, and partial zip and xml objects', () => {
    for (const limits of [
      undefined,
      {},
      { maxXmlParts: 0, maxRelationships: 0 },
      { zip: { maxEntries: 20_000 } },
      { zip: { maxRatio: 200.5 } },
      { xml: { maxElements: 1_000 } },
    ]) {
      expect(packageLimitsProblem(limits)).toBeNull();
    }
  });

  test('zero refuses every package', () => {
    expect(readOoxmlPackage(manyHeadersPackage(1), { maxXmlParts: 0 })).toMatchObject({
      ok: false,
      reason: 'too-many-xml-parts',
    });
  });
});

describe('resolvePackageLimits', () => {
  test('an unset archive or XML field keeps its default', () => {
    expect(resolvePackageLimits({ maxXmlParts: 20_000, zip: { maxEntries: 20_000 } })).toEqual({
      zip: {
        maxEntries: 20_000,
        maxTotalBytes: DEFAULT_ZIP_LIMITS.maxTotalBytes,
        maxRatio: DEFAULT_ZIP_LIMITS.maxRatio,
      },
      xml: { maxBytes: XML_HARD_MAX_BYTES },
      maxXmlParts: 20_000,
    });
  });

  test('a partial zip object raises one cap and keeps the others', () => {
    const bytes = manyHeadersPackage(20); // 24 archive entries
    expect(readOoxmlPackage(bytes, { zip: { maxEntries: 23 } })).toMatchObject({
      ok: false,
      reason: 'too-many-entries',
    });
    expect(readOoxmlPackage(bytes, { zip: { maxEntries: 24 } }).ok).toBe(true);
    // The unset total-size cap still applies: a one-byte budget refuses the archive.
    expect(readOoxmlPackage(bytes, { zip: { maxTotalBytes: 1 } }).ok).toBe(false);
  });

  test('the guide example opens a package past the default entry cap', () => {
    const bytes = manyHeadersPackage(DEFAULT_ZIP_LIMITS.maxEntries); // 10,004 archive entries
    expect(readOoxmlPackage(bytes)).toMatchObject({ ok: false, reason: 'too-many-entries' });
    // Raising only the part count is not enough: each part is one archive entry.
    expect(readOoxmlPackage(bytes, { maxXmlParts: 20_000 })).toMatchObject({
      ok: false,
      reason: 'too-many-entries',
    });
    const read = readOoxmlPackage(bytes, {
      maxXmlParts: 20_000,
      maxRelationships: 100_000,
      zip: { maxEntries: 20_000 },
    });
    expect(read.ok).toBe(true);
  });

  test('the shared defaults are frozen', () => {
    expect(Object.isFrozen(DEFAULT_ZIP_LIMITS)).toBe(true);
  });
});

describe('clipboard fragment budgets', () => {
  test('a fragment over the fragment part budget is refused, as before the default raise', () => {
    const bytes = manyHeadersPackage(FRAGMENT_PACKAGE_LIMITS.maxXmlParts);
    expect(readOoxmlPackage(bytes).ok).toBe(true);
    expect(readFragmentPackage(bytes)).toMatchObject({ ok: false, reason: 'too-many-xml-parts' });
    expect(readFragmentPackage(manyHeadersPackage(20)).ok).toBe(true);
  });
});

describe('header and footer resolution at the default caps', () => {
  test('resolves thousands of sections without a search per reference', () => {
    // 4,000 header relationships behind 45,000 hyperlinks: the last ones a search reaches.
    const read = readOoxmlPackage(manyHeadersPackage(4_000, 45_000));
    if (!read.ok) throw new Error(read.reason);
    const started = performance.now();
    const resolution = resolveHeaderFooterResolutionBySection(read.package);
    const elapsed = performance.now() - started;
    expect(resolution).toHaveLength(4_000);
    expect(resolution[3_999]!.headers.get('default')?.part.name).toBe('/word/header4000.xml');
    // Measured: a search of the list per reference took about 800 ms here, the index 16 ms.
    expect(elapsed).toBeLessThan(250);
  });
});
