/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// How a compare groups its changes: a rewritten passage reads as its new paragraphs, then its
// old ones, and lightly edited paragraphs keep the words they share. Each compare also passes
// its own accept and reject check.
import { expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { compareDocuments } from '../index.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE_DOC = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

const p = (text: string) =>
  text === '' ? '<w:p/>' : `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const table = (text: string) =>
  `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:tcPr/>${p(text)}</w:tc></w:tr></w:tbl>`;

function docx(body: string): Uint8Array {
  return zipSync(
    {
      '[Content_Types].xml': strToU8(
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          `<Override PartName="/word/document.xml" ContentType="${CT}.document.main+xml"/></Types>`
      ),
      '_rels/.rels': strToU8(
        `<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${OFFICE_DOC}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`
      ),
    },
    { mtime: new Date(2026, 0, 1) }
  );
}

/**
 * The main story as words and paragraph marks, each tagged `+` (inserted), `-` (deleted), or
 * `=` (unchanged), in document order. A mark is written `¶`.
 */
function redline(base: string, revised: string): string[] {
  const result = compareDocuments(docx(base), docx(revised), {
    authorName: 'Test',
    date: new Date('2026-01-10T12:00:00Z'),
  });
  if (!result.ok) throw new Error(result.message);
  const xml = strFromU8(unzipSync(result.bytes)['word/document.xml']!);
  const out: string[] = [];
  for (const paragraph of xml.match(/<w:p[ >][\s\S]*?<\/w:p>|<w:p\/>/g) ?? []) {
    const properties = /<w:pPr>[\s\S]*?<\/w:pPr>/.exec(paragraph)?.[0] ?? '';
    const content = paragraph.replace(properties, '');
    let state = '=';
    for (const [tag] of content.matchAll(
      /<\/?w:(?:ins|del)\b[^>]*>|<w:(?:t|delText)\b[^>]*>[^<]*/g
    )) {
      if (tag.startsWith('<w:ins')) state = '+';
      else if (tag.startsWith('<w:del') && !tag.startsWith('<w:delText')) state = '-';
      else if (tag.startsWith('</w:')) state = '=';
      else
        for (const word of tag.replace(/^<[^>]*>/, '').match(/\S+/g) ?? []) out.push(state + word);
    }
    const mark = /<w:rPr>[\s\S]*?<w:(ins|del)\b/.exec(properties)?.[1];
    out.push((mark === 'ins' ? '+' : mark === 'del' ? '-' : '=') + '¶');
  }
  return out;
}

/** The tags of a redline with runs of the same tag collapsed: `+-=` for a clean replacement. */
const shape = (items: readonly string[]) =>
  items
    .map((item) => item[0])
    .join('')
    .replace(/(.)\1+/g, '$1');

test('a rewritten passage between empty paragraphs reads as its new paragraphs, then its old ones', () => {
  const base = [
    p('Kept opening line'),
    p('Alpha harbour lantern'),
    p(''),
    p('Bravo meadow cobble'),
    p(''),
    p('Charlie orchard ribbon'),
    p('Kept closing line'),
  ].join('');
  const revised = [
    p('Kept opening line'),
    p('Delta quarry violin'),
    p(''),
    p('Echo glacier pepper'),
    p(''),
    p('Foxtrot saddle marble'),
    p('Kept closing line'),
  ].join('');
  const result = redline(base, revised);
  // One insertion of the new passage and one deletion of the old: no old paragraph sits
  // between two new ones.
  expect(shape(result)).toBe('=+-=');
  expect(result.filter((item) => item.startsWith('+')).join(' ')).toBe(
    '+Delta +quarry +violin +¶ +¶ +Echo +glacier +pepper +¶ +¶ +Foxtrot +saddle +marble +¶'
  );
});

test('new paragraphs go before a deleted table and the deleted text after it', () => {
  const base = [
    p('Kept opening line'),
    table('Old cell words'),
    p('Old trailing remnant'),
    p('End'),
  ].join('');
  const revised = [p('Kept opening line'), p('Fresh replacement phrase'), p('End')].join('');
  const result = redline(base, revised);
  const firstInserted = result.findIndex((item) => item.startsWith('+'));
  const firstDeleted = result.findIndex((item) => item.startsWith('-'));
  expect(result[firstInserted]).toBe('+Fresh');
  expect(firstInserted).toBeLessThan(firstDeleted);
  expect(result.indexOf('-Old')).toBeGreaterThan(result.indexOf('+¶'));
});

test('paragraphs that share a few words keep them unchanged', () => {
  // Each paragraph keeps two of its ten words: related text, edited word by word.
  const base = [
    p('Kept opening line'),
    p('Report alpha bravo charlie delta echo foxtrot golf hotel summary'),
    p('Notice india juliet kilo lima mike november oscar papa deadline'),
    p('Kept closing line'),
  ].join('');
  const revised = [
    p('Kept opening line'),
    p('Report quebec romeo sierra tango uniform victor whiskey xray summary'),
    p('Notice yankee zulu amber bronze copper dune ember frost deadline'),
    p('Kept closing line'),
  ].join('');
  const result = redline(base, revised);
  for (const word of ['Report', 'summary', 'Notice', 'deadline'])
    expect(result).toContain(`=${word}`);
});
