/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A Strict conformance document (ECMA-376 Part 1, 2.1) exports as its Transitional equivalent
// (Part 4, 2.1). The package reader maps the Strict namespaces and relationship types, and the
// property readers accept measurements with a unit (`ST_PositiveUniversalMeasure`, Part 1,
// 22.9.2.12): a run size (`ST_HpsMeasure`, Part 1, 17.18.42) and a page size (`ST_TwipsMeasure`,
// Part 1, 22.9.2.14). The page size is not the default, so a size that is not read shows.
import { expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { exportPdf } from '../src/index.ts';
import { formatDefaultsDocx } from './fixture.ts';

const T = 'http://schemas.openxmlformats.org/';
const S = 'http://purl.oclc.org/ooxml/';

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

const run = (properties: string, text: string) =>
  `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;

function body(spelling: 'strict' | 'transitional'): string {
  const strict = spelling === 'strict';
  const large = strict ? '<w:sz w:val="14pt"/>' : '<w:sz w:val="28"/>';
  const page = strict ? 'w:w="500pt" w:h="700pt"' : 'w:w="10000" w:h="14000"';
  return (
    `<w:p>${run(large, 'Large bold heading')}</w:p>` +
    `<w:p>${run('', 'Body text in the default size.')}</w:p>` +
    `<w:sectPr><w:pgSz ${page}/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>`
  );
}

async function pageItems(bytes: Uint8Array) {
  const result = await exportPdf(bytes, { useSystemFonts: false, fidelityPolicy: 'best-effort' });
  const pdf = await getDocument({ data: result.bytes.slice(), useSystemFonts: false }).promise;
  try {
    const page = await pdf.getPage(1);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const items = content.items.flatMap((item) =>
      'str' in item && item.str.trim() ? [{ text: item.str, size: item.transform[3] }] : []
    );
    return { pageCount: result.pageCount, width: viewport.width, height: viewport.height, items };
  } finally {
    await pdf.loadingTask.destroy();
  }
}

test('a Strict document exports the same pages, text, and sizes as its Transitional equivalent', async () => {
  const strict = strictFrom(formatDefaultsDocx(body('strict')));
  const strictXml = strFromU8(unzipSync(strict)['_rels/.rels']!);
  expect(strictXml).toContain(`${S}officeDocument/relationships/officeDocument`);
  expect(strictXml).not.toContain(`${T}officeDocument/2006/relationships/officeDocument`);

  const expected = await pageItems(formatDefaultsDocx(body('transitional')));
  const actual = await pageItems(strict);
  expect(actual).toEqual(expected);
  expect(actual.pageCount).toBe(1);
  expect(actual.width).toBeCloseTo(500, 0);
  expect(actual.height).toBeCloseTo(700, 0);
  expect(actual.items.map((item) => item.text).join(' ')).toContain('Large bold heading');
  // The heading reads `14pt` as 28 half-points, larger than the body text.
  const size = (word: string) => actual.items.find((item) => item.text === word)?.size ?? 0;
  expect(size('Large')).toBeCloseTo(14, 0);
  expect(size('Body')).toBeLessThan(size('Large'));
});
