// A transaction stages its ops into one copy of the parts map (`createStagedPackageWriter`), and
// resolves the settings part through a memo of the relationship list (`settingsPartOf`).

import { describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import {
  createStagedPackageWriter,
  readOoxmlPackage,
  withPart,
  type OoxmlPackage,
} from '../package/ooxml-package.ts';
import { settingsPartOf } from '../package/note-properties.ts';
import type { OoxmlPart } from '../package/ooxml-tree.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE_DOC =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const SETTINGS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings';
const MAIN = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

function open(settingsTarget: string): OoxmlPackage {
  const read = readOoxmlPackage(
    zipSync({
      '[Content_Types].xml': strToU8(
        `<Types xmlns="${CT_NS}">` +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          `<Override PartName="/word/document.xml" ContentType="${MAIN}.document.main+xml"/>` +
          `<Override PartName="/word/${settingsTarget}" ContentType="${MAIN}.settings+xml"/>` +
          '</Types>'
      ),
      '_rels/.rels': strToU8(
        `<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${OFFICE_DOC}" Target="word/document.xml"/></Relationships>`
      ),
      'word/_rels/document.xml.rels': strToU8(
        `<Relationships xmlns="${REL_NS}"><Relationship Id="rId2" Type="${SETTINGS_REL}" Target="${settingsTarget}"/></Relationships>`
      ),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>a</w:t></w:r></w:p></w:body></w:document>`
      ),
      [`word/${settingsTarget}`]: strToU8(`<w:settings xmlns:w="${W}"/>`),
    })
  );
  if (!read.ok) throw new Error(read.reason);
  return read.package;
}

const copied = (part: OoxmlPart): OoxmlPart => ({ ...part, root: { ...part.root } }) as OoxmlPart;

describe('createStagedPackageWriter', () => {
  test('copies the parts map once, and answers a new frozen package for each write', () => {
    const pkg = open('settings.xml');
    const body = pkg.parts.get('/word/document.xml')!;
    const stage = createStagedPackageWriter();
    const first = stage(pkg, copied(body));
    expect(first.parts).not.toBe(pkg.parts);
    const second = stage(first, copied(body));
    expect(second).not.toBe(first);
    expect(Object.isFrozen(second)).toBe(true);
    // The second write reuses the copy the first write made.
    expect(second.parts).toBe(first.parts);
    // The package the transaction started from keeps its own parts.
    expect(pkg.parts.get('/word/document.xml')).toBe(body);
  });

  test('copies again for a package that it did not make', () => {
    const pkg = open('settings.xml');
    const body = pkg.parts.get('/word/document.xml')!;
    const stage = createStagedPackageWriter();
    const first = stage(pkg, copied(body));
    const foreign = withPart(first, copied(body));
    const next = stage(foreign, copied(body));
    expect(next.parts).not.toBe(foreign.parts);
    expect(foreign.parts.get('/word/document.xml')).not.toBe(next.parts.get('/word/document.xml'));
  });
});

describe('settingsPartOf', () => {
  test('follows the relationship, also when another list names another target', () => {
    const a = open('settings.xml');
    const b = open('custom-settings.xml');
    expect(settingsPartOf(a)?.name).toBe('/word/settings.xml');
    expect(settingsPartOf(b)?.name).toBe('/word/custom-settings.xml');
    // Asked again: the memo answers per list.
    expect(settingsPartOf(a)?.name).toBe('/word/settings.xml');
    expect(settingsPartOf(b)?.name).toBe('/word/custom-settings.xml');
  });

  test('reads the staged settings part, not the one the list first resolved to', () => {
    const pkg = open('settings.xml');
    const settings = pkg.parts.get('/word/settings.xml')!;
    const staged = createStagedPackageWriter()(pkg, copied(settings));
    expect(settingsPartOf(staged)).toBe(staged.parts.get('/word/settings.xml')!);
    expect(settingsPartOf(staged)).not.toBe(settings);
  });
});
