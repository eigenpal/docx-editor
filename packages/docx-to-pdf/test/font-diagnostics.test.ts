/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { reportFontDiagnostics } from '../src/font-diagnostics.ts';
import { MAX_OUTPUT_BYTES, Work, PdfWorkLimitError } from '../src/context.ts';

test('font diagnostics retain each source and report incomplete variants', () => {
  const work = new Work(new AbortController().signal);
  const cause = new Error('Source unavailable');
  reportFontDiagnostics(
    {
      requestedFamilies: ['Application Sans'],
      defaultFamily: 'Application Sans',
      originFailures: [
        { originIndex: 0, originName: 'first', cause },
        { originIndex: 1, cause },
      ],
      families: [
        {
          family: 'Application Sans',
          coverage: 'complete',
          faces: [
            { weight: 700, style: 'normal', sourceFamily: 'Application Sans', via: 'substitution' },
          ],
        },
      ],
    },
    work
  );
  expect(work.diagnostics.filter((entry) => entry.code === 'font-origin-failed')).toHaveLength(2);
  expect(work.diagnostics[0]).toMatchObject({
    originIndex: 0,
    originName: 'first',
    message: 'A font source failed: Source unavailable',
  });
  expect(work.diagnostics[1]).toMatchObject({ originIndex: 1 });
  expect(work.diagnostics[2]).toMatchObject({
    code: 'incomplete-font',
    severity: 'information',
    message: 'Font variants use substitute faces from Application Sans; inspect fontResolution',
  });
});

test('diagnostics tolerate unsafe causes and expose one-based page numbers', () => {
  const work = new Work(new AbortController().signal);
  const cause = Object.defineProperty(new Error(), 'message', {
    get() {
      throw new Error('unsafe');
    },
  });
  reportFontDiagnostics(
    {
      requestedFamilies: [],
      defaultFamily: 'Calibri',
      families: [],
      originFailures: [{ originIndex: 0, cause }],
    },
    work
  );
  expect(work.diagnostics[0]?.message).toContain('unknown error');
  work.report('drawing', 'Unsupported drawing', 0);
  expect(work.diagnostics[1]).toMatchObject({ pageIndex: 0, pageNumber: 1 });
  expect(() => work.reserveContent(MAX_OUTPUT_BYTES + 1)).toThrow(PdfWorkLimitError);
});

test('a substitute that the font source marks similar is a font substitution, and a metric one is not', () => {
  // Georgia has a rule of its own, so a redirect without a `match` keeps its widths.
  const face = (sourceFamily: string, match?: 'similar' | 'coverage') => ({
    weight: 400 as const,
    style: 'normal' as const,
    sourceFamily,
    via: 'substitution' as const,
    substitution: {
      requested: { family: 'Georgia', weight: 400, style: 'normal' as const },
      resolved: { family: sourceFamily, weight: 400, style: 'normal' as const },
      ...(match ? { match } : {}),
    },
  });
  const report = (sourceFamily: string, match?: 'similar' | 'coverage') => {
    const work = new Work(new AbortController().signal);
    reportFontDiagnostics(
      {
        requestedFamilies: ['Georgia'],
        defaultFamily: 'Georgia',
        originFailures: [],
        families: [{ family: 'Georgia', coverage: 'complete', faces: [face(sourceFamily, match)] }],
      },
      work
    );
    return work.diagnostics.filter((entry) => entry.code === 'font-substitution');
  };
  expect(report('Brand Serif')).toHaveLength(0);
  expect(report('Brand Serif', 'coverage')).toHaveLength(1);
  expect(report('Brand Serif', 'similar')[0]).toMatchObject({
    message:
      'Georgia is drawn in Brand Serif, a face with other widths; line and page breaks can differ',
  });
});

test('a failed face names its family, URL, and reason', () => {
  const work = new Work(new AbortController().signal);
  reportFontDiagnostics(
    {
      requestedFamilies: [],
      defaultFamily: 'Calibri',
      families: [],
      originFailures: [
        {
          originIndex: 0,
          cause: {
            url: 'file:///fonts/Brand.ttf',
            request: { family: 'Brand Sans', weight: 400, style: 'normal' },
            reason: 'networkError',
            diagnostic: 'fetch failed',
          },
        },
      ],
    },
    work
  );
  expect(work.diagnostics[0]?.message).toBe(
    'A font source failed: Brand Sans (file:///fonts/Brand.ttf): networkError: fetch failed'
  );
});
