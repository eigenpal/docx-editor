/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A file can list the children of `w:sectPr` (CT_SectPr, ECMA-376 Part 1, 17.6.18) in another
// order than the schema. A new `w:type` (CT_SectType, 17.6.22) then replaces the old one, and
// the other participants keep the page size (17.6.13), margins (17.6.11), and columns (17.6.4).
import { afterEach, expect, test } from 'bun:test';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';

const harness = createPeerHarness('section-child-order', { offlineEditing: true });
afterEach(() => harness.cleanup());

const TYPE = '<w:type w:val="oddPage"/>';
const SIZE = '<w:pgSz w:w="12240" w:h="15840"/>';
const MARGINS =
  '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>';
const COLUMNS = '<w:cols w:space="720"/>';

/** The children of the section by name, with the value of `w:type`. */
function sectionOf(peer: Peer): string[] {
  const xml = serializeOoxmlPart(peer.store.bodyStore().part);
  const section = /<w:sectPr[^>]*>(.*)<\/w:sectPr>/.exec(xml)![1]!;
  return [...section.matchAll(/<w:(\w+)(?: w:val="(\w+)")?/g)]
    .map(([, name, value]) => (value ? `${name}=${value}` : name!))
    .sort();
}

for (const [name, children] of Object.entries({
  'in schema order': [TYPE, SIZE, MARGINS, COLUMNS],
  'after the margins': [SIZE, MARGINS, TYPE, COLUMNS],
  'after the page size': [SIZE, TYPE, MARGINS, COLUMNS],
})) {
  test(`a new section start keeps the other settings when w:type is ${name}`, async () => {
    const { alice, bob } = await harness.pair(
      zipDocument(`<w:p><w:r><w:t>Text</w:t></w:r></w:p><w:sectPr>${children.join('')}</w:sectPr>`)
    );
    harness.apply(alice, [{ op: 'setSectionProperties', breakType: 'continuous' }]);
    for (const peer of [alice, bob]) {
      expect(sectionOf(peer)).toEqual(['cols', 'pgMar', 'pgSz', 'type=continuous']);
      expect(peer.room.session.status()).toBe('ready');
    }
  });
}
