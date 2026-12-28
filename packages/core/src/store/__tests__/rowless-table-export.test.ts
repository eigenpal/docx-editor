// A `w:tbl` with no rows (`CT_Tbl`, ECMA-376 Part 1, 17.4.37, with no `w:tr`, `CT_Row`,
// 17.4.78) leaves the saved file. The live package keeps it, replica bytes keep it, and a
// table whose rows sit in a row-level content control is not rowless.

import { describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import {
  readOoxmlPackage,
  writeOoxmlPackage,
  writeOoxmlPackageKeepingRevisionIds,
  type OoxmlPackage,
} from '../package/ooxml-package.ts';
import { withoutRowlessTables } from '../package/rowless-table-export.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const SHELL = '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid></w:tbl>';
const table = (rows: string) =>
  `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>${rows}</w:tbl>`;
const row = (inner: string) => `<w:tr><w:tc>${inner}</w:tc></w:tr>`;

function load(body: string, header = p('Header')): OoxmlPackage {
  const bytes = zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${WML}.document.main+xml"/>` +
        `<Override PartName="/word/header1.xml" ContentType="${WML}.header+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="h" Type="${R}/header" Target="header1.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}` +
        '<w:sectPr><w:headerReference w:type="default" r:id="h"/></w:sectPr></w:body></w:document>'
    ),
    'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}">${header}</w:hdr>`),
  });
  const read = readOoxmlPackage(bytes);
  if (!read.ok) throw new Error(read.reason);
  return read.package;
}

const saved = (bytes: Uint8Array, part = 'word/document.xml') => strFromU8(unzipSync(bytes)[part]!);

describe('saving a table with no rows', () => {
  test('leaves it out of the body, a cell, and a header, and keeps the live package', () => {
    const pkg = load(
      p('Before') + SHELL + table(row(SHELL + p('In cell'))) + p('After'),
      p('hB') + SHELL + p('hA')
    );
    const bytes = writeOoxmlPackage(pkg);
    const body = saved(bytes);
    expect(body.match(/<w:tbl>/g)).toHaveLength(1);
    expect(body).toContain('In cell');
    expect(body.indexOf('Before')).toBeLessThan(body.indexOf('<w:tbl>'));
    expect(saved(bytes, 'word/header1.xml')).not.toContain('<w:tbl>');
    expect(saved(bytes, 'word/header1.xml')).toContain('hA');
    // The saved file reopens; the live package still holds every shell.
    expect(readOoxmlPackage(bytes).ok).toBe(true);
    expect(saved(writeOoxmlPackageKeepingRevisionIds(pkg)).match(/<w:tbl>/g)).toHaveLength(3);
  });

  test('keeps a table whose rows sit in a row-level content control', () => {
    const wrapped = table(`<w:sdt><w:sdtPr/><w:sdtContent>${row(p('R1'))}</w:sdtContent></w:sdt>`);
    const pkg = load(p('Before') + wrapped + p('After'));
    expect(withoutRowlessTables(pkg)).toBe(pkg);
    expect(saved(writeOoxmlPackage(pkg))).toContain('R1');
    expect(saved(writeOoxmlPackage(pkg))).toContain('<w:tbl>');
  });

  test('leaves out a table whose rows have no cells, and keeps one that has a cell', () => {
    const empty = '<w:tr><w:trPr><w:cantSplit/></w:trPr></w:tr>';
    const pkg = load(p('Before') + table(empty + empty) + table(empty + row(p('R2'))) + p('After'));
    const body = saved(writeOoxmlPackage(pkg));
    expect(body.match(/<w:tbl>/g)).toHaveLength(1);
    expect(body).toContain('R2');
    expect(saved(writeOoxmlPackageKeepingRevisionIds(pkg)).match(/<w:tbl>/g)).toHaveLength(2);
  });

  test('returns the package itself when no part holds a rowless table', () => {
    const pkg = load(p('Before') + table(row(p('R1'))) + p('After'));
    expect(withoutRowlessTables(pkg)).toBe(pkg);
  });

  test('checks for a rowless table inside the fallback of an otherwise plain paragraph', () => {
    const pkg = load(
      '<w:p><w:r><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">' +
        `<mc:Fallback>${SHELL}</mc:Fallback></mc:AlternateContent></w:r></w:p>`
    );
    expect(saved(writeOoxmlPackageKeepingRevisionIds(pkg))).toContain('<w:tbl>');
    expect(saved(writeOoxmlPackage(pkg))).not.toContain('<w:tbl>');
  });
});
