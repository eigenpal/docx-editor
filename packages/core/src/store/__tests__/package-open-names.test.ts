// Package open: backslash ZIP item names, percent-encoded relationship targets, and compound
// files. Every fixture is synthetic. ECMA-376 Part 2, 6.2.2.2 (part names), 6.4.1 (relative
// references), 7.3.3 and 7.3.5 (ZIP item names).

import { describe, expect, test } from 'bun:test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { openDiagnosticCode } from '../../automation/diagnostics.ts';
import { compoundFileKind, hasCompoundFileSignature } from '../package/compound-file.ts';
import { readOoxmlPackage, writeOoxmlPackage } from '../package/ooxml-package.ts';
import { normalizeZipItemName, resolveInternalTarget } from '../package/opc-names.ts';
import { readZip } from '../package/zip.ts';

const CONTENT_TYPES =
  '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '</Types>';
const rootRels = (target: string): string =>
  '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="${target}"/>` +
  '</Relationships>';
const DOCUMENT =
  '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
  '<w:body><w:p><w:r><w:t>Synthetic text</w:t></w:r></w:p></w:body></w:document>';

function docx(names: { types: string; rels: string; doc: string }, target: string): Uint8Array {
  return zipSync({
    [names.types]: strToU8(CONTENT_TYPES),
    [names.rels]: strToU8(rootRels(target)),
    [names.doc]: strToU8(DOCUMENT),
  });
}
const SLASH = { types: '[Content_Types].xml', rels: '_rels/.rels', doc: 'word/document.xml' };
const BACKSLASH = { types: '[Content_Types].xml', rels: '_rels\\.rels', doc: 'word\\document.xml' };

const refusal = (r: { ok: boolean; reason?: string }): string | undefined =>
  r.ok ? undefined : r.reason;

describe('ZIP item names with a backslash separator', () => {
  test('a backslash reads as a forward slash', () => {
    expect(normalizeZipItemName('word\\document.xml')).toEqual({
      ok: true,
      partName: '/word/document.xml',
    });
    expect(normalizeZipItemName('word\\_rels\\document.xml.rels')).toEqual({
      ok: true,
      partName: '/word/_rels/document.xml.rels',
    });
  });

  test('traversal, root, drive, and UNC forms are refused after the separator changes', () => {
    expect(refusal(normalizeZipItemName('..\\..\\x'))).toBe('dot-segment');
    expect(refusal(normalizeZipItemName('word\\..\\..\\x'))).toBe('dot-segment');
    expect(refusal(normalizeZipItemName('\\x'))).toBe('drive-or-unc');
    expect(refusal(normalizeZipItemName('\\\\server\\share\\x'))).toBe('drive-or-unc');
    expect(refusal(normalizeZipItemName('C:\\x'))).toBe('drive-or-unc');
    expect(refusal(normalizeZipItemName('word\\.\\x'))).toBe('dot-segment');
  });

  test('a backslash entry that names a traversal refuses the archive before inflation', () => {
    const zip = zipSync({ '..\\..\\x': strToU8('payload') });
    const read = readZip(zip);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.reason).toBe('bad-name');
  });

  test('a directory entry that ends with a backslash is skipped', () => {
    const read = readZip(zipSync({ 'word\\': new Uint8Array(0), 'word\\a.xml': strToU8('1') }));
    expect(read.ok).toBe(true);
    if (read.ok) expect([...read.entries.keys()]).toEqual(['/word/a.xml']);
  });

  test('directory entries count toward the entry cap', () => {
    const dirs: Record<string, Uint8Array> = {};
    for (let i = 0; i < 1000; i++) dirs[`d${i}/`] = new Uint8Array(0);
    const read = readZip(zipSync(dirs), { maxEntries: 1, maxTotalBytes: 1024, maxRatio: 200 });
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.reason).toBe('too-many-entries');
    const mixed = zipSync({ 'word/': new Uint8Array(0), 'word/a.xml': strToU8('1') });
    const capped = readZip(mixed, { maxEntries: 1, maxTotalBytes: 1024, maxRatio: 200 });
    expect(capped.ok).toBe(false);
    if (!capped.ok) expect(capped.reason).toBe('too-many-entries');
    expect(readZip(mixed, { maxEntries: 2, maxTotalBytes: 1024, maxRatio: 200 }).ok).toBe(true);
  });

  test('a harmless odd directory entry is still skipped', () => {
    for (const name of ['./', 'foo./', 'a//b/', '/']) {
      const read = readZip(zipSync({ [name]: new Uint8Array(0), 'word/a.xml': strToU8('1') }));
      expect(read.ok).toBe(true);
      if (read.ok) expect([...read.entries.keys()]).toEqual(['/word/a.xml']);
    }
  });

  test('a directory entry with a traversal name refuses the archive', () => {
    for (const name of ['../', '..\\', 'word/../../', 'a/%2e%2e/../', 'C:\\', '\\\\srv\\']) {
      const read = readZip(zipSync({ [name]: new Uint8Array(0), 'word/a.xml': strToU8('1') }));
      expect(read.ok).toBe(false);
      if (!read.ok) expect(read.reason).toBe('bad-name');
    }
  });

  test('a double-encoded entry name cannot stand in for another part', () => {
    expect(refusal(normalizeZipItemName('word/%2564ocument.xml'))).toBe('bad-encoding');
    const zip = zipSync({
      '[Content_Types].xml': strToU8(CONTENT_TYPES),
      '_rels/.rels': strToU8(rootRels('word/document.xml')),
      'word/document.xml': strToU8(DOCUMENT),
      'word/%2564ocument.xml': strToU8(DOCUMENT.replace('Synthetic text', 'Other text')),
    });
    const read = readOoxmlPackage(zip);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.reason).toBe('bad-name');
  });

  test('two spellings of one part are refused as duplicates', () => {
    const zip = zipSync({ 'word/a.xml': strToU8('1'), 'word\\a.xml': strToU8('2') });
    const read = readZip(zip);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.reason).toBe('bad-name');
  });

  test('a package stored with backslash names opens and saves canonical names', () => {
    const read = readOoxmlPackage(docx(BACKSLASH, 'word/document.xml'));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.package.mainDocumentPart).toBe('/word/document.xml');
    const saved = Object.keys(unzipSync(writeOoxmlPackage(read.package)));
    expect(saved).toContain('word/document.xml');
    expect(saved).toContain('_rels/.rels');
    expect(saved.some((name) => name.includes('\\'))).toBe(false);
  });
});

describe('percent-encoded relationship targets', () => {
  test('an encoded character in a name decodes', () => {
    expect(resolveInternalTarget('/', 'word/document%2Exml')).toEqual({
      ok: true,
      partName: '/word/document.xml',
    });
    expect(resolveInternalTarget('/word/document.xml', 'media/image%201.png')).toEqual({
      ok: true,
      partName: '/word/media/image 1.png',
    });
  });

  test('traversal, separators, drives, and double encoding stay refused after decoding', () => {
    const owner = '/word/document.xml';
    expect(refusal(resolveInternalTarget(owner, '%2E%2E/x'))).toBe('encoded-dot');
    expect(refusal(resolveInternalTarget('/', '%2E%2E/x'))).toBe('encoded-dot');
    expect(refusal(resolveInternalTarget(owner, '%2e/x'))).toBe('encoded-dot');
    expect(refusal(resolveInternalTarget(owner, '%2e%2E%2Fx'))).toBe('encoded-separator');
    expect(refusal(resolveInternalTarget(owner, '%5Cx'))).toBe('encoded-separator');
    expect(refusal(resolveInternalTarget(owner, '%252E%252E/x'))).toBe('bad-encoding');
    expect(refusal(resolveInternalTarget(owner, 'document%252Exml'))).toBe('bad-encoding');
    expect(refusal(resolveInternalTarget(owner, '..\\..\\x'))).toBe('backslash');
    expect(refusal(resolveInternalTarget(owner, '\\x'))).toBe('backslash');
    expect(refusal(resolveInternalTarget(owner, 'C:\\x'))).toBe('backslash');
    expect(refusal(resolveInternalTarget(owner, 'C:/x'))).toBe('drive-or-unc');
    expect(refusal(resolveInternalTarget(owner, 'C%3A/x'))).toBe('drive-or-unc');
    expect(refusal(resolveInternalTarget(owner, '//host/x'))).toBe('drive-or-unc');
    expect(refusal(resolveInternalTarget(owner, 'document%2E'))).toBe('segment-trailing-dot');
    expect(refusal(resolveInternalTarget(owner, '%00x'))).toBe('control-char');
    expect(refusal(resolveInternalTarget('/', '../x'))).toBe('traversal-escape');
  });

  test('an encoded colon outside a drive form decodes', () => {
    expect(resolveInternalTarget('/word/document.xml', 'ab%3Ac.xml')).toEqual({
      ok: true,
      partName: '/word/ab:c.xml',
    });
  });

  test('a malformed percent sequence is refused', () => {
    const owner = '/word/document.xml';
    expect(refusal(resolveInternalTarget(owner, 'document%2'))).toBe('bad-encoding');
    expect(refusal(resolveInternalTarget(owner, 'document%ZZxml'))).toBe('bad-encoding');
    expect(refusal(resolveInternalTarget(owner, '%C3'))).toBe('bad-encoding');
  });

  test('a package whose main document target is percent-encoded opens', () => {
    const read = readOoxmlPackage(docx(SLASH, 'word/document%2Exml'));
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.package.mainDocumentPart).toBe('/word/document.xml');
  });

  test('a traversing encoded target refuses the package', () => {
    const read = readOoxmlPackage(docx(SLASH, '%2E%2E/word/document.xml'));
    expect(read.ok).toBe(false);
    if (!read.ok) {
      expect(read.reason).toBe('bad-relationship-target');
      expect(openDiagnosticCode(read.reason)).toBe('open.relationships-invalid');
    }
  });
});

/** A synthetic compound file: the header, then one directory sector with one stream entry. */
function compoundFile(streamName: string | null, sectorShift = 9): Uint8Array {
  const sector = 1 << sectorShift;
  const bytes = new Uint8Array(sector * 3);
  bytes.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  bytes[0x1e] = sectorShift;
  const directory = sector; // sector 0, after the header sector
  const write = (entry: number, name: string, type: number): void => {
    for (let i = 0; i < name.length; i++) bytes[entry + i * 2] = name.charCodeAt(i);
    bytes[entry + 0x40] = (name.length + 1) * 2;
    bytes[entry + 0x42] = type;
  };
  write(directory, 'Root Entry', 5);
  if (streamName !== null) write(directory + 128 * 3, streamName, 2);
  return bytes;
}

describe('compound files', () => {
  test('the signature is detected and a short or other input is not', () => {
    expect(hasCompoundFileSignature(compoundFile(null))).toBe(true);
    expect(hasCompoundFileSignature(new Uint8Array([0xd0, 0xcf, 0x11]))).toBe(false);
    expect(hasCompoundFileSignature(strToU8('PK\u0003\u0004'))).toBe(false);
    expect(compoundFileKind(new Uint8Array(0))).toBeNull();
  });

  test('an EncryptedPackage stream reads as a password-protected package', () => {
    expect(compoundFileKind(compoundFile('EncryptedPackage'))).toBe('encrypted-package');
    expect(compoundFileKind(compoundFile('EncryptedPackage', 12))).toBe('encrypted-package');
  });

  test('any other compound file reads as the legacy binary format', () => {
    expect(compoundFileKind(compoundFile('WordDocument'))).toBe('legacy-binary');
    expect(compoundFileKind(compoundFile(null))).toBe('legacy-binary');
    // The name must be a stream with the exact length, not text that merely contains it.
    expect(compoundFileKind(compoundFile('EncryptedPackageX'))).toBe('legacy-binary');
  });

  test('the directory chain the header names is read past the slot window', () => {
    // Directory in sector 9000, past the 4 MiB slot window. FAT sector 70 of the header DIFAT
    // holds the entry for sector 9000, and FAT sector 1 is that sector.
    const directory = 9000;
    const bytes = new Uint8Array((directory + 2) * 512);
    bytes.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    bytes[0x1e] = 9;
    const view = new DataView(bytes.buffer);
    view.setUint32(0x30, directory, true);
    for (let i = 0; i < 109; i++) view.setUint32(0x4c + i * 4, 0xffffffff, true);
    view.setUint32(0x4c + 70 * 4, 1, true);
    view.setUint32((1 + 1) * 512 + (directory % 128) * 4, 0xfffffffe, true);
    const entry = (directory + 1) * 512 + 128;
    const name = 'EncryptedPackage';
    for (let i = 0; i < name.length; i++) bytes[entry + i * 2] = name.charCodeAt(i);
    bytes[entry + 0x40] = (name.length + 1) * 2;
    bytes[entry + 0x42] = 2;
    expect(compoundFileKind(bytes)).toBe('encrypted-package');
  });

  test('a directory chain that loops or points outside the file ends the walk', () => {
    const bytes = compoundFile(null);
    const view = new DataView(bytes.buffer);
    view.setUint32(0x30, 0xfffffff0, true);
    expect(compoundFileKind(bytes)).toBe('legacy-binary');
    view.setUint32(0x30, 0, true);
    view.setUint32(0x4c, 0, true); // the FAT is the directory sector: the chain may loop
    expect(compoundFileKind(bytes)).toBe('legacy-binary');
  });

  test('a header with no directory is still a compound file', () => {
    const header = compoundFile(null).slice(0, 512);
    expect(compoundFileKind(header)).toBe('legacy-binary');
    expect(compoundFileKind(header.slice(0, 8))).toBe('legacy-binary');
  });

  test('the package reader names each kind with its own open code', () => {
    const legacy = readOoxmlPackage(compoundFile('WordDocument'));
    expect(legacy).toEqual({ ok: false, reason: 'legacy-binary-format' });
    expect(openDiagnosticCode('legacy-binary-format')).toBe('open.legacy-binary-format');
    const encrypted = readOoxmlPackage(compoundFile('EncryptedPackage'));
    expect(encrypted).toEqual({ ok: false, reason: 'password-protected' });
    expect(openDiagnosticCode('password-protected')).toBe('open.password-protected');
  });

  test('bytes that are not a compound file keep the ZIP refusal', () => {
    const read = readOoxmlPackage(strToU8('not a zip'));
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.reason).toBe('inflate-error');
  });
});
