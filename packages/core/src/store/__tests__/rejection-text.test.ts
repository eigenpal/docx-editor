import { describe, expect, test } from 'bun:test';
import { zipSync } from 'fflate';
import {
  COMPOUND_FILE_DETAIL,
  describeDocumentRejection,
  readOoxmlPackage,
  readZip,
} from '../index.ts';

describe('describeDocumentRejection', () => {
  test('states the cause in plain words and keeps the code', () => {
    expect(describeDocumentRejection('too-deep', '/word/document.xml')).toBe(
      'XML nesting exceeds the depth limit of 256 levels (too-deep): /word/document.xml'
    );
    expect(describeDocumentRejection('dtd-forbidden')).toBe(
      'an XML part declares a DTD, and DTDs are not supported (dtd-forbidden)'
    );
    expect(describeDocumentRejection('undeclared-prefix')).toBe(
      'an XML part uses a namespace prefix that it does not declare (undeclared-prefix)'
    );
    expect(describeDocumentRejection('no-main-document')).toBe(
      'the package has no main document part (no-main-document)'
    );
  });

  test('names a ZIP limit from the limit field or from the detail', () => {
    expect(describeDocumentRejection('too-large', undefined, 'zip.maxTotalBytes')).toBe(
      'the uncompressed package exceeds the size limit (too-large)'
    );
    expect(describeDocumentRejection('too-large', 'limit zip.maxRatio is 200')).toBe(
      'the package exceeds the decompression ratio limit (too-large): limit zip.maxRatio is 200'
    );
  });

  test('an unknown code still reads as a refusal', () => {
    expect(describeDocumentRejection('something-new')).toBe(
      'the package cannot be read (something-new)'
    );
    expect(describeDocumentRejection('__proto__')).toBe('the package cannot be read (__proto__)');
  });
});

describe('ZIP refusal details', () => {
  test('a compound file (CFB) is told apart from corrupt ZIP data', () => {
    const header = new Uint8Array(512);
    header.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    expect(readZip(header)).toEqual({
      ok: false,
      reason: 'inflate-error',
      detail: COMPOUND_FILE_DETAIL,
    });
    expect(describeDocumentRejection('inflate-error', COMPOUND_FILE_DETAIL)).toContain(
      'encrypted or password-protected document'
    );
    // The package read names the kind of compound file.
    const read = readOoxmlPackage(header);
    expect(read).toEqual({ ok: false, reason: 'legacy-binary-format' });
    if (read.ok) return;
    expect(describeDocumentRejection(read.reason)).toBe(
      'the file is a compound file (CFB) in a legacy binary format, such as .doc, not a ZIP package (legacy-binary-format)'
    );
    expect(describeDocumentRejection('password-protected')).toContain(
      'password-protected document, stored as an encrypted compound file'
    );
    expect(readZip(new Uint8Array([1, 2, 3]))).toEqual({ ok: false, reason: 'inflate-error' });
  });

  test('a limit refusal carries the limit value', () => {
    const entries: Record<string, Uint8Array> = {};
    for (let i = 0; i < 3; i++) entries[`p${i}.xml`] = new Uint8Array(0);
    const bytes = zipSync(entries);
    expect(readZip(bytes, { maxEntries: 2, maxTotalBytes: 1000 })).toMatchObject({
      ok: false,
      reason: 'too-many-entries',
      detail: 'limit zip.maxEntries is 2',
    });
    expect(
      readZip(zipSync({ 'a.xml': new Uint8Array(100) }), { maxEntries: 5, maxTotalBytes: 10 })
    ).toMatchObject({
      ok: false,
      reason: 'too-large',
      limit: 'zip.maxTotalBytes',
      detail: 'limit zip.maxTotalBytes is 10 bytes',
    });
  });

  test('reads a limit name only from a size refusal, and only a known one', () => {
    expect(describeDocumentRejection('bad-name', 'limit zip.maxRatio spoof')).not.toContain(
      'ratio'
    );
    expect(describeDocumentRejection('too-large', undefined, '__proto__')).not.toContain('[object');
    expect(describeDocumentRejection('too-large', 'limit zip.maxRatio is 100')).toContain(
      'decompression ratio'
    );
  });
});
