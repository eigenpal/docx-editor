// A package that another participant built is as untrusted as a DOCX file. `openPackageSteps`
// may skip the file, and must refuse what the reader refuses.

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import {
  readOoxmlPackage,
  writeOoxmlPackage,
  type OoxmlPackage,
  type OoxmlPackageLimits,
} from '../../package/ooxml-package.ts';
import type { RelationshipRecord } from '../../package/relationships.ts';
import { openPackageSteps, opensAsPackage } from '../opening-package.ts';
import { validateRemoteCanonicalPackage } from '../tree-package-remote.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

function room(extra: Record<string, string> = {}): OoxmlPackage {
  const read = readOoxmlPackage(
    zipSync({
      '[Content_Types].xml': strToU8(
        `<Types xmlns="${PACKAGE}/content-types">` +
          `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
          `<Default Extension="xml" ContentType="application/xml"/>` +
          `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`
      ),
      '_rels/.rels': strToU8(
        `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${OFFICE}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>Alpha</w:t></w:r></w:p></w:body></w:document>`
      ),
      ...Object.fromEntries(Object.entries(extra).map(([name, text]) => [name, strToU8(text)])),
    })
  );
  if (!read.ok) throw new Error(read.reason);
  return read.package;
}

function open(pkg: OoxmlPackage, limits?: OoxmlPackageLimits) {
  const steps = openPackageSteps(pkg, limits);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

const withBytes = (pkg: OoxmlPackage, name: string): OoxmlPackage => ({
  ...pkg,
  partBytes: new Map([...pkg.partBytes, [name, new Uint8Array([1, 2, 3])]]),
});

const withTarget = (pkg: OoxmlPackage, ownerPart: string, rawTarget: string): OoxmlPackage => {
  const type = `${OFFICE}/image`;
  const record = { ownerPart, id: 'rId99', type, rawTarget, targetMode: 'Internal', order: 99 };
  const records = [...(pkg.relationships.get(ownerPart) ?? []), record as RelationshipRecord];
  return { ...pkg, relationships: new Map([...pkg.relationships, [ownerPart, records]]) };
};

const without = (pkg: OoxmlPackage, name: string): OoxmlPackage => {
  const [parts, partBytes] = [new Map(pkg.parts), new Map(pkg.partBytes)];
  parts.delete(name);
  partBytes.delete(name);
  return { ...pkg, parts, partBytes };
};

describe('openPackageSteps', () => {
  test('opens a sound package with its own trees and IDs', () => {
    const pkg = room();
    expect(opensAsPackage(pkg)).toBe(true);
    const opened = open(pkg);
    if (!opened.ok) throw new Error(opened.reason);
    expect(opened.package.parts.get('/word/document.xml')).toBe(
      pkg.parts.get('/word/document.xml')!
    );
  });

  test('lists a part that no reader can parse, as the reader does', () => {
    const read = room({
      'word/_rels/document.xml.rels': `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rIdX" Type="${OFFICE}/customXml" Target="../customXml/item1.xml"/></Relationships>`,
      'customXml/item1.xml': '<root><a>Alpha & Omega</a></root>',
    });
    expect(read.unreadParts).toHaveLength(1);
    const { unreadParts: _dropped, ...shared } = read;
    const opened = open(shared as OoxmlPackage);
    if (!opened.ok) throw new Error(opened.reason);
    expect(opened.package.unreadParts).toEqual(read.unreadParts);
  });

  for (const name of ['/../evil.bin', '/word/../../evil.bin', '//evil.bin', '/word/%2e%2e/a.bin']) {
    test(`refuses the part name ${name}`, () => {
      const pkg = withBytes(room(), name);
      expect(opensAsPackage(pkg)).toBe(false);
      expect(open(pkg)).toMatchObject({ ok: false, reason: 'bad-name' });
      expect(validateRemoteCanonicalPackage(pkg)).not.toBeNull();
      expect(() => writeOoxmlPackage(pkg)).toThrow();
    });
  }

  test('refuses two names that differ only in letter case', () => {
    const pkg = withBytes(withBytes(room(), '/word/media/a.png'), '/word/media/A.png');
    expect(open(pkg)).toMatchObject({ ok: false, reason: 'bad-name' });
  });

  for (const target of ['../../../evil.bin', 'media/../../../evil.bin']) {
    test(`does not open the internal target ${target} without the reader`, () => {
      const pkg = withTarget(room(), '/word/document.xml', target);
      expect(opensAsPackage(pkg)).toBe(false);
      const written = readOoxmlPackage(writeOoxmlPackage(pkg));
      expect(open(pkg).ok).toBe(written.ok);
    });
  }

  test('refuses a package without a WordprocessingML main part', () => {
    const pkg = room({ 'word/styles.xml': `<w:styles xmlns:w="${W}"/>` });
    expect(open(without(pkg, '/word/document.xml')).ok).toBe(false);
    expect(opensAsPackage({ ...pkg, mainDocumentPart: '/word/missing.xml' })).toBe(false);
    expect(opensAsPackage({ ...pkg, mainDocumentPart: '/word/styles.xml' })).toBe(false);
  });

  test('applies the limits of a host to the trees', () => {
    const pkg = room();
    expect(open(pkg, { xml: { maxElements: 3 } }).ok).toBe(false);
    expect(open(pkg, { maxXmlParts: 100 }).ok).toBe(true);
  });
});
