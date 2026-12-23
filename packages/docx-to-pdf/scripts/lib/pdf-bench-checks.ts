/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRef,
  PDFStream,
  type PDFObject,
} from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

/** Every output check. The self-test adds at least one known defect for each. */
export const BENCH_CHECKS = [
  'file',
  'pages',
  'text',
  'position',
  'fonts',
  'unused-objects',
  'diagnostics',
  'same-output',
  'font-resolutions',
  'compressions',
] as const;
export interface BenchProblem {
  readonly check: (typeof BENCH_CHECKS)[number];
  readonly message: string;
}
export interface BenchWork {
  readonly compressions: number;
  readonly fontResolutions: number;
}
/** What one export reported, apart from its times. */
export interface BenchOutput {
  readonly pageCount: number;
  readonly bytes: number;
  readonly sha256: string;
  readonly diagnostics: Readonly<Record<string, number>>;
  readonly work?: BenchWork;
}

/** The regular and bold faces that every generated page uses. */
const FONT_PROGRAMS = 2;
const PAGE_SIZE = [0, 0, 612, 792];
const MARGIN = 72;

const withoutSpaces = (text: string) => text.replace(/\s+/g, '');

/** PDF readers repair a cut file and show the pages that remain, so check its end directly. */
function fileProblem(bytes: Uint8Array): string | undefined {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (file.toString('latin1', 0, 5) !== '%PDF-') return 'The file does not start with %PDF-.';
  const end = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(file.toString('latin1', file.length - 64));
  if (!end) return 'The file does not end with startxref and %%EOF. It is incomplete.';
  const table = Number(end[1]);
  return file.toString('latin1', table, table + 4) === 'xref'
    ? undefined
    : `startxref points to byte ${table}, which does not start the cross-reference table.`;
}

/** Compare the pages that an independent reader sees with the text the document was built from. */
async function pageProblems(
  bytes: Uint8Array,
  expected: readonly string[]
): Promise<BenchProblem[]> {
  const problems: BenchProblem[] = [];
  const reader = await getDocument({
    // The reader takes ownership of its input and refuses a Node.js Buffer.
    data: new Uint8Array(bytes),
    useSystemFonts: false,
    stopAtErrors: true,
  }).promise;
  try {
    if (reader.numPages !== expected.length)
      problems.push({
        check: 'pages',
        message: `Expected ${expected.length} pages. The PDF has ${reader.numPages}.`,
      });
    const wrongText: string[] = [];
    const wrongPosition: string[] = [];
    for (let index = 0; index < Math.min(reader.numPages, expected.length); index++) {
      const page = await reader.getPage(index + 1);
      const items = (await page.getTextContent()).items.filter((item) => 'str' in item);
      const actual = withoutSpaces(items.map(({ str }) => str).join(''));
      const wanted = withoutSpaces(expected[index]!);
      if (actual !== wanted) {
        let at = 0;
        while (at < wanted.length && actual[at] === wanted[at]) at++;
        const near = (text: string) => JSON.stringify(text.slice(at, at + 24));
        wrongText.push(
          `page ${index + 1}, character ${at + 1}: expected ${near(wanted)}, found ${near(actual)}`
        );
      }
      const outside = items.find(({ str, width, transform: [, , , , x, y] }) => {
        const [left, bottom, right, top] = PAGE_SIZE;
        return (
          str.trim() !== '' &&
          !(
            x >= left! + MARGIN - 1 &&
            x + width <= right! - MARGIN + 1 &&
            y >= bottom! + MARGIN - 1 &&
            y <= top! - MARGIN + 1
          )
        );
      });
      if (outside || page.view.some((value, side) => Math.abs(value - PAGE_SIZE[side]!) > 0.01))
        wrongPosition.push(`page ${index + 1}`);
      page.cleanup();
    }
    if (wrongText.length)
      problems.push({
        check: 'text',
        message: `${wrongText.length} of ${expected.length} pages have wrong text. First: ${wrongText[0]}.`,
      });
    if (wrongPosition.length)
      problems.push({
        check: 'position',
        message: `${wrongPosition.length} pages have the wrong size or text outside the margins. First: ${wrongPosition[0]}.`,
      });
  } finally {
    await reader.loadingTask.destroy();
  }
  return problems;
}

/** Find work that reached the file but that no page uses. A reader never shows these objects. */
async function objectReport(
  bytes: Uint8Array
): Promise<{ problems: BenchProblem[]; streams: number }> {
  const { context } = await PDFDocument.load(bytes, {
    updateMetadata: false,
    throwOnInvalidObject: true,
  });
  const used = new Set<PDFRef>();
  const pending: (PDFObject | undefined)[] = [context.trailerInfo.Root, context.trailerInfo.Info];
  while (pending.length) {
    const value = pending.pop();
    if (value instanceof PDFRef) {
      if (used.has(value)) continue;
      used.add(value);
      pending.push(context.lookup(value));
    } else if (value instanceof PDFArray) pending.push(...value.asArray());
    else if (value instanceof PDFDict) pending.push(...value.values());
    else if (value instanceof PDFStream) pending.push(value.dict);
  }
  const objects = context.enumerateIndirectObjects();
  const unused = objects.filter(([ref]) => !used.has(ref));
  const streams = objects.filter(([, object]) => object instanceof PDFStream).length;
  const fonts = objects.filter(
    ([, object]) => object instanceof PDFDict && object.has(PDFName.of('FontFile2'))
  ).length;
  const problems: BenchProblem[] = [];
  if (unused.length)
    problems.push({
      check: 'unused-objects',
      message: `${unused.length} of ${objects.length} objects are in the file, but no page uses them. First: ${unused[0]![0]}.`,
    });
  if (fonts !== FONT_PROGRAMS)
    problems.push({
      check: 'fonts',
      message: `Expected ${FONT_PROGRAMS} embedded fonts for the document, found ${fonts}.`,
    });
  return { problems, streams };
}

/** Check a finished PDF against the text of the generated document. */
export async function checkPdf(
  bytes: Uint8Array,
  expected: readonly string[]
): Promise<{ problems: BenchProblem[]; streams: number }> {
  const file = fileProblem(bytes);
  if (file) return { problems: [{ check: 'file', message: file }], streams: 0 };
  try {
    const pages = await pageProblems(bytes, expected);
    const { problems, streams } = await objectReport(bytes);
    return { problems: [...pages, ...problems], streams };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      problems: [{ check: 'file', message: `A PDF reader rejects the file: ${message}` }],
      streams: 0,
    };
  }
}

/**
 * Check what every export reported, first, warm, and counted. {@link checkPdf} reads one PDF, so
 * its result covers the other exports only when they all wrote the same bytes.
 */
export function checkExports(
  exports: readonly BenchOutput[],
  pdf: Pick<BenchOutput, 'bytes' | 'sha256'>,
  expectedPages: number
): BenchProblem[] {
  const problems: BenchProblem[] = [];
  const list = (values: Iterable<number | string>) => [...new Set(values)].join(', ');
  const wrongPages = exports.filter(({ pageCount }) => pageCount !== expectedPages);
  if (wrongPages.length)
    problems.push({
      check: 'pages',
      message: `${wrongPages.length} of ${exports.length} exports reported a wrong pageCount. Expected ${expectedPages}, found ${list(wrongPages.map(({ pageCount }) => pageCount))}.`,
    });
  const different = exports.filter(
    ({ bytes, sha256 }) => bytes !== pdf.bytes || sha256 !== pdf.sha256
  );
  if (different.length)
    problems.push({
      check: 'same-output',
      message: `${different.length} of ${exports.length} exports of the same bytes did not produce the checked PDF.`,
    });
  const codes = list(exports.flatMap(({ diagnostics }) => Object.keys(diagnostics)));
  if (codes)
    problems.push({
      check: 'diagnostics',
      message: `The document uses only supported content, but the export reported ${codes}.`,
    });
  return problems;
}

/**
 * Find work whose result the converter discards. One export opens the document once, and the
 * converter compresses a stream only to put it in the PDF. Fewer compressions are correct.
 */
export function checkWork(
  work: BenchWork,
  streams: number,
  call: 'first' | 'warm'
): BenchProblem[] {
  const problems: BenchProblem[] = [];
  if (work.fontResolutions !== 1)
    problems.push({
      check: 'font-resolutions',
      message:
        work.fontResolutions === 0
          ? `The ${call} export did not report a font resolution. Look for a reused document, or for a converter that does not call onFontResolution.`
          : `The ${call} export resolved its fonts ${work.fontResolutions} times. Look for a repeated open.`,
    });
  if (work.compressions > streams)
    problems.push({
      check: 'compressions',
      message: `The ${call} export compressed ${work.compressions} streams, but the PDF has ${streams}. Look for repeated page or font output.`,
    });
  else if (call === 'first' && work.compressions === 0)
    problems.push({
      check: 'compressions',
      message:
        'The first export used no counted compression function. Update the count in pdf-bench-worker.mjs.',
    });
  return problems;
}
