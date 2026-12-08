/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A caller that reads only `error.message` can tell a resource limit from invalid input.
import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import {
  ExportResourceError,
  exportPdf,
  PdfDocumentOpenError,
  PdfFidelityError,
  PdfOutputLimitError,
  PdfPageLimitError,
} from '../src/index.ts';
import { MAX_OPERATIONS, PdfWorkLimitError, Work } from '../src/context.ts';
import { docx, paragraph } from './fixture.ts';

async function openError(bytes: Uint8Array): Promise<PdfDocumentOpenError> {
  try {
    await exportPdf(bytes, { useSystemFonts: false });
  } catch (error) {
    expect(error).toBeInstanceOf(PdfDocumentOpenError);
    return error as PdfDocumentOpenError;
  }
  throw new Error('the export did not refuse');
}

const CONTENT_TYPES =
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
const ROOT_RELS =
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>';

function packageWith(documentXml: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(CONTENT_TYPES),
    '_rels/.rels': strToU8(ROOT_RELS),
    'word/document.xml': strToU8(documentXml),
  });
}

describe('PDF refusal messages', () => {
  test('an open refusal states its cause and keeps its code', async () => {
    const corrupt = await openError(new Uint8Array([1, 2, 3]));
    expect(corrupt.reason).toBe('inflate-error');
    expect(corrupt.message).toBe(
      'Cannot open DOCX: the ZIP data is invalid or corrupt (inflate-error)'
    );

    const nested = '<w:sdt><w:sdtContent>'.repeat(300) + '</w:sdtContent></w:sdt>'.repeat(300);
    const deep = await openError(
      packageWith(
        `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${nested}</w:body></w:document>`
      )
    );
    expect(deep.reason).toBe('too-deep');
    expect(deep.message).toContain('XML nesting exceeds the depth limit of 256 levels (too-deep)');

    const dtd = await openError(
      packageWith(
        '<!DOCTYPE w:document><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>'
      )
    );
    expect(dtd.message).toContain('DTDs are not supported (dtd-forbidden): /word/document.xml');
  });

  test('a compound file (CFB) is refused as a legacy or password-protected document', async () => {
    const compound = (stream: string): Uint8Array => {
      const bytes = new Uint8Array(512 * 2);
      bytes.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
      for (let i = 0; i < stream.length; i++) bytes[512 + i * 2] = stream.charCodeAt(i);
      bytes[512 + 0x40] = (stream.length + 1) * 2;
      bytes[512 + 0x42] = 2;
      return bytes;
    };
    const legacy = await openError(compound('WordDocument'));
    expect(legacy.reason).toBe('legacy-binary-format');
    expect(legacy.message).toContain('legacy binary format, such as .doc');
    const encrypted = await openError(compound('EncryptedPackage'));
    expect(encrypted.reason).toBe('password-protected');
    expect(encrypted.message).toContain('password-protected document');
  });

  test('a ZIP limit refusal names the limit and its value', async () => {
    const entries: Record<string, Uint8Array> = {};
    for (let i = 0; i < 10_001; i++) entries[`word/extra/p${i}.xml`] = new Uint8Array(0);
    const error = await openError(zipSync(entries, { level: 0 }));
    expect(error.reason).toBe('too-many-entries');
    expect(error.message).toBe(
      'Cannot open DOCX: the package has more entries than the entry limit allows (too-many-entries): limit zip.maxEntries is 10000'
    );
  });

  test('limit errors say which limit the conversion exceeds', () => {
    expect(new PdfPageLimitError(10, 12).message).toBe(
      'PDF layout exceeds the page limit: laid out 12 pages; maxPages is 10'
    );
    expect(new PdfOutputLimitError(100, 150).message).toBe(
      'PDF output exceeds the size limit: encoded 150 bytes; maxOutputBytes is 100'
    );
    const work = new Work(new AbortController().signal);
    let caught: unknown;
    try {
      work.reserveContent(Number.MAX_SAFE_INTEGER);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PdfWorkLimitError);
    expect((caught as PdfWorkLimitError).limitKind).toBe('content');
    expect((caught as Error).message).toMatch(
      /^PDF page content exceeds the work limit of \d+ bytes$/
    );
    expect(() => new Work(new AbortController().signal, 0, 250).check()).toThrow(
      'PDF conversion exceeds the time limit of 250 ms (timeoutMs)'
    );
    let timedOut: unknown;
    try {
      new Work(new AbortController().signal, 0, 250).check();
    } catch (error) {
      timedOut = error;
    }
    expect(timedOut).toBeInstanceOf(ExportResourceError);
    expect((timedOut as ExportResourceError).code).toBe('timedOut');
  });

  test('each work limit names its kind and value', () => {
    const caught = (run: () => void): PdfWorkLimitError => {
      try {
        run();
      } catch (error) {
        expect(error).toBeInstanceOf(PdfWorkLimitError);
        return error as PdfWorkLimitError;
      }
      throw new Error('the work limit did not refuse');
    };
    const operations = caught(() => {
      const work = new Work(new AbortController().signal);
      for (let i = 0; i <= MAX_OPERATIONS; i++) work.tick();
    });
    expect(operations).toMatchObject({ limitKind: 'operations', limit: MAX_OPERATIONS });
    expect(operations.message).toBe(
      `PDF drawing operations exceed the work limit of ${MAX_OPERATIONS}`
    );
    const diagnostics = caught(() => {
      const work = new Work(new AbortController().signal);
      for (let i = 0; i <= 10_000; i++) work.report('font', `Substituted face ${i}.`);
    });
    expect(diagnostics).toMatchObject({ limitKind: 'diagnostics', limit: 10_000 });
    expect(diagnostics.message).toBe('PDF diagnostics exceed the limit of 10000');
    expect(new PdfWorkLimitError().message).toBe(
      'PDF content, operations, or diagnostics exceed a work limit'
    );
  });

  test('a fidelity refusal names the first unsupported content', () => {
    const error = new PdfFidelityError([
      { code: 'drawing', message: 'Image has no validated raster bytes.', severity: 'unsupported' },
      { code: 'font', message: 'Substituted face.', severity: 'approximation' },
    ]);
    expect(error.message).toBe(
      "PDF export cannot faithfully represent all requested content: drawing: Image has no validated raster bytes (and 1 more). Use fidelityPolicy 'best-effort' to export with diagnostics."
    );
  });

  test('a document that opens still converts', async () => {
    const result = await exportPdf(docx(paragraph('Readable')), { useSystemFonts: false });
    expect(result.pageCount).toBe(1);
  });
});
