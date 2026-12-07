import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { FONT_ASSET_MANIFEST } from '@docx-editor.dev/fonts';
import { openHeadlessDocument } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, TablePaginationError } from '@docx-editor.dev/core/layout';
import {
  DocumentOpenError,
  ExportResourceError,
  exportMarkdown,
  exportMarkdownFrom,
  openDocumentForExport,
} from '../src/index.ts';
import { docx } from './fixture.ts';

describe('server-first defaults', () => {
  test('one-shot conversion preserves structured DOCX open failures', async () => {
    const error = await exportMarkdown(new Uint8Array([1, 2, 3])).catch((caught) => caught);
    expect(error).toBeInstanceOf(DocumentOpenError);
    expect(error).toMatchObject({ reason: 'inflate-error' });
  });

  test('an open refusal states its cause in plain words and keeps its code', async () => {
    const error = await exportMarkdown(new Uint8Array([1, 2, 3])).catch((caught) => caught);
    expect(error.message).toBe(
      'Unable to open DOCX for export: the ZIP data is invalid or corrupt (inflate-error)'
    );
    const header = new Uint8Array(512);
    header.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    const compound = await exportMarkdown(header).catch((caught) => caught);
    expect(compound).toBeInstanceOf(DocumentOpenError);
    expect(compound).toMatchObject({ reason: 'inflate-error', detail: 'compound-file' });
    expect(compound.message).toContain('encrypted or password-protected document');
    expect(new DocumentOpenError('aborted', 'stopped').message).toBe(
      'Unable to open DOCX for export: the caller aborted the conversion (aborted): stopped'
    );
  });

  test('one-shot conversion exposes layout invariants through the shared typed error', async () => {
    // The measurer raises the fail-closed layout invariant, independent of one document shape.
    const fallback = createFixedMeasurer();
    const bytes = docx('<w:p><w:r><w:t>Invariant</w:t></w:r></w:p>');
    const measurer = {
      measure: () => {
        throw new TablePaginationError('table-row-overheight', 'Authored overheight row');
      },
      lineMetrics: (style: Parameters<typeof fallback.lineMetrics>[0]) =>
        fallback.lineMetrics(style),
    };
    const error = await exportMarkdown(bytes, { measurer }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ExportResourceError);
    expect(error).toMatchObject({ code: 'layoutInvariant' });
    expect((error as Error).cause).toMatchObject({ name: 'TablePaginationError' });
  });

  test('pins the exact packaged font manifest used by server/browser shaping parity', () => {
    const fingerprint = createHash('sha256')
      .update(JSON.stringify(FONT_ASSET_MANIFEST))
      .digest('hex');
    expect(fingerprint).toBe('72bb25197cc0fe7828ce5b8037461e4a2d16314a66095601ae49080e27568098');
  });

  test('uses the shaped path without a DOM and produces a pinned pagination golden', async () => {
    const bytes = docx(
      '<w:p><w:r><w:t>The quick brown fox jumps over the lazy dog repeatedly across this narrow page.</w:t></w:r></w:p>' +
        '<w:sectPr><w:pgSz w:w="2880" w:h="2880"/><w:pgMar w:top="360" w:right="360" w:bottom="360" w:left="360"/></w:sectPr>'
    );
    const opened = await openDocumentForExport(bytes);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    try {
      expect(opened.session.fontResolution).toMatchObject({
        defaultFamily: 'Calibri',
        originFailures: [],
      });
      const layout = await opened.session.layout();
      expect(layout.pages).toHaveLength(1);
      const paragraph = layout.pages[0]?.fragments.find(
        (fragment) => fragment.kind === 'paragraph'
      );
      expect(paragraph?.kind === 'paragraph' ? paragraph.lines.length : 0).toBe(4);
      const translated = await exportMarkdown(bytes);
      expect(translated.fontResolution).toEqual(opened.session.fontResolution);
      expect(translated.markdown).toBe(
        'The quick brown fox jumps over the lazy dog repeatedly across this narrow page\\.'
      );
    } finally {
      opened.session.dispose();
    }
  });

  test('reports unavailable font evidence for live views using shared shaping', async () => {
    const parsed = openHeadlessDocument(docx('<w:p><w:r><w:t>Live view</w:t></w:r></w:p>'));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const opened = await openDocumentForExport(parsed.view);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    try {
      expect(opened.session.fontResolution).toBeNull();
      expect((await exportMarkdownFrom(opened.session)).fontResolution).toBeNull();
    } finally {
      opened.session.dispose();
    }
  });

  test('pins shaped pagination and translation for the shared comprehensive layout fixture', async () => {
    const bytes = new Uint8Array(
      await readFile(
        new URL('../../../e2e/fixtures/comprehensive-element-test.docx', import.meta.url)
      )
    );
    const opened = await openDocumentForExport(bytes);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    try {
      const layout = await opened.session.layout();
      const bodyLineCount = layout.pages.reduce(
        (total, page) =>
          total +
          page.fragments.reduce(
            (lines, fragment) =>
              lines + (fragment.kind === 'paragraph' ? fragment.lines.length : 0),
            0
          ),
        0
      );
      const translated = await exportMarkdownFrom(opened.session);
      const markdownHash = createHash('sha256').update(translated.markdown).digest('hex');
      expect({
        pages: layout.pages.length,
        bodyLineCount,
        markdownLength: translated.markdown.length,
        headers: translated.pages.filter((page) => page.headerMarkdown.length > 0).length,
        footers: translated.pages.filter((page) => page.footerMarkdown.length > 0).length,
        markdownHash,
      }).toEqual({
        // Small table text no longer reserves an inherited, taller cell-end mark.
        pages: 25,
        bodyLineCount: 280,
        // Includes the four checkbox symbols, two authored nonbreaking hyphens, and the
        // operator of the one n-ary equation. A leading column break writes no whitespace-only
        // line in front of its paragraph.
        markdownLength: 17_199,
        headers: 24,
        footers: 24,
        markdownHash: 'bfaf24d39c4b75d0e96452e812ccfce3376a133cf61d9b3019d73b3f234d2de2',
      });
      expect(translated.markdown).toContain('Summation: ∑i\\=1ni');
      expect(translated.markdown).toStartWith('**COMPREHENSIVE WORD ELEMENT**');
      expect(translated.markdown).toEndWith(
        'Endnote 2: Additional bibliography reference – Smith et al\\., 2025\\.'
      );
    } finally {
      opened.session.dispose();
    }
  });
});
