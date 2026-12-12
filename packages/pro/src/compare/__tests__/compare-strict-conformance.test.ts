/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Strict conformance documents (ECMA-376 Part 1, 2.1) compare as their Transitional
// equivalents (Part 4, 2.1), in any combination of inputs. The package reader removes
// `w:conformance="strict"` (`CT_Document`, `ST_ConformanceClass`; Part 1, 17.2.3 and
// 22.9.2.2), so the redline is consistent Transitional markup.
import { expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { buildDocx } from '../../../../../scripts/compare-corpus/docx-builder.ts';
import { p } from '../../../../../scripts/compare-corpus/xml.ts';
import { compareDocuments } from '../index.ts';

const S = 'http://purl.oclc.org/ooxml/';
const DATE = new Date('2026-01-10T12:00:00Z');

/**
 * The same package with Strict identifiers and `w:conformance="strict"`. The rewrite covers the
 * parts these fixtures hold; document property parts would need their own Strict names.
 */
function strictFrom(bytes: Uint8Array): Uint8Array {
  const files = unzipSync(bytes);
  for (const name of Object.keys(files)) {
    if (!/\.(xml|rels)$/.test(name)) continue;
    const xml = strFromU8(files[name]!).replace(
      /http:\/\/schemas\.openxmlformats\.org\/(wordprocessingml|drawingml|officeDocument)\/2006\//g,
      `${S}$1/`
    );
    files[name] = strToU8(
      name === 'word/document.xml'
        ? xml.replace('<w:document ', '<w:document w:conformance="strict" ')
        : xml
    );
  }
  return zipSync(files);
}

const original = buildDocx({ body: p('The first clause stays.') + p('The old term applies.') });
const revised = buildDocx({ body: p('The first clause stays.') + p('The new term applies.') });

function redline(base: Uint8Array, next: Uint8Array) {
  const result = compareDocuments(base, next, { authorName: 'Test', date: DATE });
  if (!result.ok) throw new Error(`${result.code}: ${result.message}`);
  return result;
}

const document = (bytes: Uint8Array) => strFromU8(unzipSync(bytes)['word/document.xml']!);

test('Strict inputs compare in every combination with the Transitional result', () => {
  expect(document(strictFrom(original))).toContain(`xmlns:w="${S}wordprocessingml/main"`);
  const expected = redline(original, revised);
  expect(expected.changed).toBe(true);
  for (const [base, next] of [
    [strictFrom(original), strictFrom(revised)],
    [original, strictFrom(revised)],
    [strictFrom(original), revised],
  ] as const) {
    const result = redline(base, next);
    expect(result.changed).toBe(true);
    expect(result.revisionCount).toBe(expected.revisionCount);
    const xml = document(result.bytes);
    expect(xml).toContain('<w:del ');
    expect(xml).toContain('<w:ins ');
    expect(xml).toContain('old');
    expect(xml).toContain('new');
    for (const [name, bytes] of Object.entries(unzipSync(result.bytes))) {
      if (!/\.(xml|rels)$/.test(name)) continue;
      const part = strFromU8(bytes);
      expect(part).not.toContain(S);
      expect(part).not.toContain('w:conformance');
    }
  }
});

test('a Strict document compared with itself reports no change and returns its own bytes', () => {
  const strict = strictFrom(original);
  const result = redline(strict, strictFrom(original));
  expect(result.changed).toBe(false);
  expect(result.revisionCount).toBe(0);
  // With no change there is no redline: the result is the original document, still Strict.
  expect(result.bytes).toEqual(strict);
  expect(redline(strict, original).changed).toBe(false);
});
