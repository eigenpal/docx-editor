// The default package limits admit documents with many sections, each with its own headers and
// footers, and stay finite.

import { describe, expect, test } from 'bun:test';
import { DEFAULT_OOXML_PACKAGE_LIMITS, readOoxmlPackage } from '../package/ooxml-package.ts';
import { DEFAULT_ZIP_LIMITS } from '../package/zip.ts';
import { manyHeadersPackage } from './many-headers-package.fixture.ts';

describe('default package limits', () => {
  test('a package with 510 header parts opens with the defaults', () => {
    const result = readOoxmlPackage(manyHeadersPackage(510));
    if (!result.ok) throw new Error(result.reason);
    // 510 headers, the main document part, and two relationships parts.
    expect(result.package.parts.size).toBe(513);
  });

  test('a configured part limit below the package still refuses it', () => {
    const result = readOoxmlPackage(manyHeadersPackage(510), { maxXmlParts: 512 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('too-many-xml-parts');
  });

  test('a configured relationship limit below the package refuses it', () => {
    const result = readOoxmlPackage(manyHeadersPackage(20), { maxRelationships: 10 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('too-many-relationships');
  });

  test('the defaults are finite and follow the archive entry cap', () => {
    expect(Number.isSafeInteger(DEFAULT_OOXML_PACKAGE_LIMITS.maxXmlParts)).toBe(true);
    expect(Number.isSafeInteger(DEFAULT_OOXML_PACKAGE_LIMITS.maxRelationships)).toBe(true);
    // Every XML part is one archive entry, so a larger part cap could never apply.
    expect(DEFAULT_OOXML_PACKAGE_LIMITS.maxXmlParts).toBe(DEFAULT_ZIP_LIMITS.maxEntries);
    expect(DEFAULT_OOXML_PACKAGE_LIMITS.maxRelationships).toBe(5 * DEFAULT_ZIP_LIMITS.maxEntries);
    expect(Object.isFrozen(DEFAULT_OOXML_PACKAGE_LIMITS)).toBe(true);
  });

  test('a package at the archive entry cap reads within the part limit', () => {
    // [Content_Types].xml, two relationships parts, and the main document part are the rest.
    const headers = DEFAULT_ZIP_LIMITS.maxEntries - 4;
    const result = readOoxmlPackage(manyHeadersPackage(headers));
    if (!result.ok) throw new Error(result.reason);
    expect(result.package.parts.size).toBe(headers + 3);
  });
});
