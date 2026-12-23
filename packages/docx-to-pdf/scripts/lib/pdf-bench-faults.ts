/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { PDFArray, PDFDocument, PDFName, type PDFPage } from 'pdf-lib';
import type { BenchOutput, BenchProblem } from './pdf-bench-checks.ts';

/** A PDF with one known defect, and the check that must report it. */
export interface PdfFault {
  readonly name: string;
  readonly check: BenchProblem['check'];
  readonly apply: (bytes: Uint8Array) => Promise<Uint8Array>;
}

function edited(change: (pdf: PDFDocument) => Promise<void> | void): PdfFault['apply'] {
  return async (bytes) => {
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    await change(pdf);
    return pdf.save({ useObjectStreams: false, addDefaultPage: false });
  };
}

const contents = (page: PDFPage) => page.node.lookup(PDFName.of('Contents'), PDFArray).asArray();

function setContents(pdf: PDFDocument, page: PDFPage, streams: ReturnType<typeof contents>) {
  page.node.set(PDFName.of('Contents'), pdf.context.obj(streams));
}

/** Apply each fault to a correct PDF of at least two pages. */
export const PDF_FAULTS: readonly PdfFault[] = [
  {
    name: 'the end of the file is missing',
    check: 'file',
    apply: async (bytes) => bytes.slice(0, Math.floor(bytes.length * 0.9)),
  },
  {
    name: 'the last page is missing',
    check: 'pages',
    apply: edited((pdf) => pdf.removePage(pdf.getPageCount() - 1)),
  },
  {
    name: 'a page appears twice',
    check: 'pages',
    apply: edited(async (pdf) => {
      const [copy] = await pdf.copyPages(pdf, [0]);
      pdf.addPage(copy);
    }),
  },
  {
    name: 'a page has the content of another page',
    check: 'text',
    apply: edited((pdf) => setContents(pdf, pdf.getPage(1), contents(pdf.getPage(0)))),
  },
  {
    name: 'a page is painted twice',
    check: 'text',
    apply: edited((pdf) => {
      const page = pdf.getPage(0);
      setContents(pdf, page, [...contents(page), ...contents(page)]);
    }),
  },
  {
    name: 'a page is painted 60 points too high',
    check: 'position',
    apply: edited((pdf) => {
      const move = pdf.context.register(pdf.context.stream('1 0 0 1 0 60 cm\n'));
      setContents(pdf, pdf.getPage(0), [move, ...contents(pdf.getPage(0))]);
    }),
  },
  {
    name: 'a page embeds its own copies of the fonts',
    check: 'fonts',
    apply: async (bytes) => {
      const other = await PDFDocument.load(bytes, { updateMetadata: false });
      return edited(async (pdf) => {
        const [copy] = await pdf.copyPages(other, [0]);
        pdf.removePage(0);
        pdf.insertPage(0, copy);
      })(bytes);
    },
  },
  {
    name: 'a discarded page stays in the file',
    check: 'unused-objects',
    apply: edited((pdf) => {
      pdf.context.register(pdf.getPage(0).node.clone());
    }),
  },
];

/** A wrong value that only the last export reports, and the check that must report it. */
export interface ExportFault {
  readonly name: string;
  readonly check: BenchProblem['check'];
  readonly apply: (output: BenchOutput) => BenchOutput;
}

export const EXPORT_FAULTS: readonly ExportFault[] = [
  {
    name: 'only the last export reports another page',
    check: 'pages',
    apply: (output) => ({ ...output, pageCount: output.pageCount + 1 }),
  },
  {
    name: 'only the last export has another hash',
    check: 'same-output',
    apply: (output) => ({ ...output, sha256: output.sha256.split('').reverse().join('') }),
  },
  {
    name: 'only the last export has another size',
    check: 'same-output',
    apply: (output) => ({ ...output, bytes: output.bytes + 1 }),
  },
  {
    name: 'only the last export reports a diagnostic',
    check: 'diagnostics',
    apply: (output) => ({ ...output, diagnostics: { 'missing-glyph': 1 } }),
  },
];

/** Replace the last of several correct exports with a faulty one. */
export function withFault(exports: readonly BenchOutput[], { apply }: ExportFault): BenchOutput[] {
  return [...exports.slice(0, -1), apply(exports.at(-1)!)];
}
