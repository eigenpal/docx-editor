// The parts a removed header or footer owned alone go with it (`hf-owned-parts.ts`).
//
// A header (`hdr`, ECMA-376 §17.10.4) reaches charts, embedded objects, and pictures through its
// own relationships, and a chart reaches its workbook and pictures in turn. Each part goes once
// no relationship in the package reaches it; a part something else still uses stays.

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { readOoxmlPackage, type OoxmlPackage } from '../index.ts';
import { withoutUnreferencedOwnedParts } from '../package/hf-owned-parts.ts';
import { withoutPart } from '../package/package-edit.ts';

const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const C = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const CHART = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml';

const rels = (items: readonly (readonly [string, string, string])[]) =>
  `<Relationships xmlns="${REL}">` +
  items
    .map(
      ([id, type, target]) => `<Relationship Id="${id}" Type="${R}/${type}" Target="${target}"/>`
    )
    .join('') +
  '</Relationships>';

/** Two headers. Header 1 owns chart 1 (with a workbook and a picture); both headers use chart 2. */
function pkg(): OoxmlPackage {
  const bytes = zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>' +
        '<Default Extension="xlsx" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"/>' +
        `<Override PartName="/word/document.xml" ContentType="${WML}.document.main+xml"/>` +
        `<Override PartName="/word/header1.xml" ContentType="${WML}.header+xml"/>` +
        `<Override PartName="/word/header2.xml" ContentType="${WML}.header+xml"/>` +
        `<Override PartName="/word/charts/chart1.xml" ContentType="${CHART}"/>` +
        `<Override PartName="/word/charts/chart2.xml" ContentType="${CHART}"/></Types>`
    ),
    '_rels/.rels': strToU8(rels([['rId1', 'officeDocument', 'word/document.xml']])),
    'word/document.xml': strToU8(`<w:document xmlns:w="${W}"><w:body><w:p/></w:body></w:document>`),
    'word/_rels/document.xml.rels': strToU8(
      rels([
        ['rH1', 'header', 'header1.xml'],
        ['rH2', 'header', 'header2.xml'],
      ])
    ),
    'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}"><w:p/></w:hdr>`),
    'word/header2.xml': strToU8(`<w:hdr xmlns:w="${W}"><w:p/></w:hdr>`),
    'word/_rels/header1.xml.rels': strToU8(
      rels([
        ['rC1', 'chart', 'charts/chart1.xml'],
        ['rC2', 'chart', 'charts/chart2.xml'],
        ['rDoc', 'officeDocument', 'document.xml'],
      ])
    ),
    'word/_rels/header2.xml.rels': strToU8(rels([['rC2', 'chart', 'charts/chart2.xml']])),
    'word/charts/chart1.xml': strToU8(`<c:chartSpace xmlns:c="${C}"><c:chart/></c:chartSpace>`),
    'word/charts/_rels/chart1.xml.rels': strToU8(
      rels([
        ['rBook', 'package', '../embeddings/book1.xlsx'],
        ['rImg', 'image', '../media/fill.png'],
      ])
    ),
    'word/charts/chart2.xml': strToU8(`<c:chartSpace xmlns:c="${C}"><c:chart/></c:chartSpace>`),
    'word/embeddings/book1.xlsx': strToU8('XLSX'),
    'word/media/fill.png': strToU8('PNG'),
  });
  const read = readOoxmlPackage(bytes);
  if (!read.ok) throw new Error(read.reason);
  return read.package;
}

const names = (p: OoxmlPackage) =>
  [...new Set([...p.parts.keys(), ...p.partBytes.keys()])]
    .filter((name) => /\/(charts|embeddings|media)\/[^_]|document\.xml$/.test(name))
    .sort();

describe('removing the parts a removed header owned alone', () => {
  test('a chart, its workbook, and its picture go; a chart the other header uses stays', () => {
    const source = pkg();
    const removed = withoutPart(source, '/word/header1.xml');
    expect(removed.ok).toBe(true);
    const candidates = ['/word/charts/chart1.xml', '/word/charts/chart2.xml', '/word/document.xml'];
    const next = withoutUnreferencedOwnedParts(removed.pkg, candidates);
    expect(next).not.toBeNull();
    expect(names(next!)).toEqual(['/word/charts/chart2.xml', '/word/document.xml']);
    expect(next!.relationships.get('/word/charts/chart1.xml')).toBeUndefined();
    expect(next!.contentTypes.overrides.has('/word/charts/chart1.xml')).toBe(false);
  });

  test('a part that a relationship still reaches stays', () => {
    const source = pkg();
    const next = withoutUnreferencedOwnedParts(source, ['/word/charts/chart1.xml']);
    expect(next).toBe(source);
  });
});
