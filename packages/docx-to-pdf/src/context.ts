/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { ExportResourceError } from '@docx-editor.dev/core/export';
import type { PdfDiagnostic } from './types.ts';
import type { LayoutBox } from '@docx-editor.dev/core/layout';
import { deflate, deflateSync } from 'node:zlib';
import { promisify } from 'node:util';
import { availableParallelism } from 'node:os';
import type { PDFContext, PDFPage, PDFRawStream } from 'pdf-lib';

export const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
export const MAX_OPERATIONS = 2_000_000;
/** Most diagnostics one conversion records. */
const MAX_DIAGNOSTICS = 10_000;
/**
 * Paint work grows with the page count, so a long document gets a budget per laid-out
 * page on top of the fixed one. Dense text pages use about 3,300 operations and 90 KB of
 * uncompressed content; the per-page budgets leave room for twice that. The ceilings
 * keep the largest allowed export bounded.
 */
const OPERATIONS_PER_PAGE = 6_000;
const CONTENT_BYTES_PER_PAGE = 192 * 1024;
const MAX_SCALED_OPERATIONS = 40_000_000;
const MAX_SCALED_CONTENT_BYTES = 8 * MAX_OUTPUT_BYTES;
export function positiveLimit(value: number, maximum: number, name: string): number {
  if (!Number.isSafeInteger(value) || value <= 0 || value > maximum)
    throw new RangeError(`${name} must be an integer from 1 to ${maximum}`);
  return value;
}
export function isPdfCoordinate(value: number): boolean {
  return Number.isFinite(value) && Math.abs(value) <= 1_000_000;
}
export function roundedCoordinate(value: number): number {
  if (!isPdfCoordinate(value)) throw new RangeError('Invalid PDF coordinate');
  if (Number.isInteger(value)) return value;
  // Multiplication can round a number onto a half-integer. Only that case needs
  // decimal conversion to determine which side the original binary value occupied.
  const scaled = value * 1_000_000;
  const rounded = Math.round(scaled);
  if (Math.abs(scaled - rounded) === 0.5) return Number(value.toFixed(6));
  return rounded / 1_000_000;
}
export function number(value: number): string {
  return String(roundedCoordinate(value));
}
/**
 * Device grid that filled rectangles are painted on: 1/300 inch, the same grid
 * `text.ts` snaps baselines to. Measured, not guessed: every edge of every filled
 * rectangle in the expected PDFs lands on it — 5348 of 5348 thin-rule edges and 380 of
 * 384 larger fill edges across seventeen documents.
 */
const PAINT_GRID_PT = 0.24;

const onGrid = (value: number): number => Math.round(value / PAINT_GRID_PT) * PAINT_GRID_PT;

/**
 * The edge of a border rule that lies on an edge of the box it borders: a cell, or a
 * paragraph's border box. `'top'` and `'bottom'` name a horizontal rule, `'left'` and
 * `'right'` a vertical one.
 */
export type RuleEdge = 'top' | 'bottom' | 'left' | 'right';

/**
 * How {@link rect} puts a rectangle on the paint grid.
 *
 * - `false`: exact coordinates.
 * - `true` (a mark such as an underline): the ORIGIN, the left and PDF bottom edges, rounds
 *   to the grid and the EXTENT goes DOWN to it.
 * - `'fill'` (a shading area): each of the four edges rounds to the nearest grid point.
 * - A {@link RuleEdge} (a border rule): the named edge rounds to the grid and the thickness
 *   goes DOWN to it from there. A vertical rule's length rounds at both ends, like a fill. A
 *   horizontal rule's length runs from its rounded left edge and goes DOWN to the grid.
 */
export type PaintGrid = boolean | 'fill' | RuleEdge;

/**
 * A filled rectangle in PDF user space.
 *
 * A gridded EXTENT goes DOWN to the grid, which is the expected output: an authored 0.5pt
 * border paints 0.48, 1pt paints 0.96 and 4pt paints 3.84. Rounding both edges instead would
 * make a border's painted thickness depend on where it happens to sit, which the expected
 * thicknesses show it does not.
 *
 * A fill rounds all four edges, so a rule must round the edge it SHARES with the fill it
 * borders, or a strip of the fill shows beside a thin rule. That edge depends on the rule:
 * a top rule shares its top edge, an inward bottom rule its bottom edge, a rule that starts
 * on a grid line and runs down or right its top or left edge. The caller names it with a
 * {@link RuleEdge}.
 *
 * A rule's length rounds at both ends, as the fill's edges do. A side rule that runs the
 * height of its box then meets the fill's top and bottom, and a horizontal rule ends where
 * the fill ends and where the next cell's rule starts, with no break between them.
 *
 * The origin is a finished absolute position, rounded exactly once, so nothing accumulates
 * and layout cannot move. That is the distinction that matters: the same snap applied to a
 * quantity later SUMMED (a per-line height) regresses badly, and applied to how a mark is
 * drawn rather than where it sits it is a wash. See
 * `.cache/pdf/claude-picbullet/FONT-GRID-FINDING.md`.
 *
 * A rectangle that had extent keeps at least one grid unit of it, so a hairline thinner
 * than the grid cannot collapse to nothing.
 */
export function rect(
  box: LayoutBox,
  x: number,
  y: number,
  height: number,
  grid: PaintGrid = false
): string {
  const left = box.x + x;
  const top = height - box.y - y;
  const bottom = top - box.height;
  if (!grid)
    return `${number(left)} ${number(bottom)} ${number(box.width)} ${number(box.height)} re`;
  const floored = (value: number): number =>
    value > 0 ? Math.max(PAINT_GRID_PT, Math.floor(value / PAINT_GRID_PT) * PAINT_GRID_PT) : 0;
  // The span from `from` to `to` with both ends on the grid, as `[start, extent]`.
  const rounded = (from: number, to: number): [number, number] => {
    const start = onGrid(from);
    return [start, to > from ? Math.max(PAINT_GRID_PT, onGrid(to) - start) : 0];
  };
  if (grid === true)
    return `${number(onGrid(left))} ${number(onGrid(bottom))} ${number(floored(box.width))} ${number(floored(box.height))} re`;
  if (grid === 'fill') {
    const [l, w] = rounded(left, left + box.width);
    const [b, h] = rounded(bottom, top);
    return `${number(l)} ${number(b)} ${number(w)} ${number(h)} re`;
  }
  if (grid === 'top' || grid === 'bottom') {
    // A horizontal rule: the named edge on the grid, the thickness down from it, both ends of
    // the length on the grid.
    const h = floored(box.height);
    const b = grid === 'top' ? onGrid(top) - h : onGrid(bottom);
    const [l, w] = rounded(left, left + box.width);
    return `${number(l)} ${number(b)} ${number(w)} ${number(h)} re`;
  }
  // A vertical rule: the named edge on the grid, the thickness in from it, both ends of the
  // length on the grid.
  const [b, h] = rounded(bottom, top);
  const w = floored(box.width);
  const l = grid === 'left' ? onGrid(left) : onGrid(left + box.width) - w;
  return `${number(l)} ${number(b)} ${number(w)} ${number(h)} re`;
}
/**
 * `box` widened to `right`, both in the coordinates `x` offsets, so that {@link rect} with
 * `grid` puts its right edge on the grid point nearest `right`. A band that runs on to the
 * next span then shares that span's grid-rounded left edge, with no hairline between them.
 */
export function widenToGridEdge(box: LayoutBox, x: number, right: number): LayoutBox {
  const width = onGrid(right + x) - onGrid(box.x + x);
  return width > 0 ? { ...box, width: width + PAINT_GRID_PT / 2 } : box;
}
/**
 * A hyperlink target as the content of a PDF literal string, or `null` to write no link.
 *
 * `PDFString.of` writes `(value)` with no escaping at all, so a `)` inside a file-supplied
 * href closes the string and everything after it is raw PDF inside the action dictionary:
 * `https://x/) /S /JavaScript /JS (...` would do exactly that. The scheme allowlist does not
 * stop it. The three bytes a literal string cannot carry bare — `\`, `(`, `)` — are escaped
 * as PDF defines, and a target with anything outside printable ASCII is refused rather than
 * approximated: a URI is ASCII by definition, and the alternatives are not links.
 */
export function pdfLiteralUri(href: string): string | null {
  if (href.length === 0 || href.length > 2048) return null;
  for (let index = 0; index < href.length; index += 1) {
    const code = href.charCodeAt(index);
    if (code < 0x20 || code > 0x7e) return null;
  }
  return href.replace(/[\\()]/g, (character) => `\\${character}`);
}
/**
 * A `FlateDecode` stream compressed by the runtime's native zlib. pdf-lib's `flateStream` runs
 * the same algorithm in JavaScript, which was most of the time spent writing a long document's
 * pages. The decoded content is the same; the compressed bytes can differ between runtimes. A
 * string is taken byte per UTF-16 unit, as pdf-lib takes it.
 */
export function flateStream(
  context: PDFContext,
  contents: string | Uint8Array,
  dict: StreamDict = {}
): PDFRawStream {
  const bytes = typeof contents === 'string' ? Buffer.from(contents, 'latin1') : contents;
  return compressedStream(context, deflateSync(bytes), dict);
}

// One document can use up to eight native compression workers. The server configures
// libuv before Node starts. Keep short exports synchronous and bound total queued input.
export function pageCompressionConcurrency(pages: number): number {
  const configured = Number(process.env.UV_THREADPOOL_SIZE ?? 4);
  const threads = Number.isSafeInteger(configured) && configured > 0 ? configured : 4;
  return pages < 4 ? 1 : Math.min(pages, threads, availableParallelism(), 8);
}

const deflatePage = promisify(deflate);

/** Compress a page on the Node worker pool. The caller bounds outstanding pages. */
export async function compressPage(context: PDFContext, contents: string): Promise<PDFRawStream> {
  const compressed = await deflatePage(Buffer.from(contents, 'latin1'));
  return compressedStream(context, compressed, {});
}

function compressedStream(
  context: PDFContext,
  deflated: Uint8Array,
  dict: StreamDict
): PDFRawStream {
  // A small result is a view of zlib's 16 KiB output chunk. pdf-lib keeps every stream until
  // the save, so keep only the bytes rather than one chunk per page.
  const owned =
    deflated.buffer.byteLength > deflated.byteLength * 2 ? new Uint8Array(deflated) : deflated;
  return context.stream(owned, { ...dict, Filter: 'FlateDecode' });
}
type StreamDict = NonNullable<Parameters<PDFContext['stream']>[1]>;
const pageHeights = new WeakMap<PDFPage, number>();
/**
 * A page's height in user space. pdf-lib walks the page tree and parses the media box on
 * every `getHeight()`, and paint asks once per span. The exporter never resizes a page.
 */
export function pageHeight(page: PDFPage): number {
  let height = pageHeights.get(page);
  if (height === undefined) pageHeights.set(page, (height = page.getHeight()));
  return height;
}
const HEX_BYTES = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, '0'));
export function hex(value: number): string {
  // A UTF-16 code unit or a character code: always four digits, no wider.
  if (value >= 0 && value <= 0xffff && Number.isInteger(value))
    return HEX_BYTES[value >> 8]! + HEX_BYTES[value & 0xff]!;
  return value.toString(16).padStart(4, '0');
}
export function unicodeHex(text: string): string {
  const out: string[] = [];
  for (let i = 0; i < text.length; i++) out.push(hex(text.charCodeAt(i)));
  return out.join('');
}
/** Device grid that painted output uses: 1/300 inch. */
const PAGE_GRID_PT = 0.24;

/** Round a page dimension onto the device grid, as saved PDF output writes it. */
export function onDeviceGrid(value: number): number {
  return Number((Math.round(value / PAGE_GRID_PT) * PAGE_GRID_PT).toFixed(6));
}

export function color(value: string | null | undefined): string {
  if (!value || value === '000000') return '0 0 0';
  const v = /^[a-f\d]{6}$/i.test(value) ? value : '000000';
  return [0, 2, 4].map((i) => number(parseInt(v.slice(i, i + 2), 16) / 255)).join(' ');
}
export class Work {
  readonly diagnostics: PdfDiagnostic[] = [];
  private readonly seen = new Set<string>();
  private operations = 0;
  private contentBytes = 0;
  private operationLimit = MAX_OPERATIONS;
  private contentLimit = MAX_OUTPUT_BYTES;
  constructor(
    readonly signal: AbortSignal,
    readonly deadline = Infinity,
    /** The `timeoutMs` the deadline came from, for the refusal message. */
    readonly timeoutMs?: number
  ) {}
  check(): void {
    if (Date.now() >= this.deadline)
      throw new ExportResourceError('timedOut', timeLimitMessage(this.timeoutMs));
    if (this.signal.aborted)
      throw this.signal.reason instanceof ExportResourceError
        ? this.signal.reason
        : new ExportResourceError('aborted', 'PDF conversion aborted', {
            cause: this.signal.reason,
          });
  }
  /** Size the paint budgets for a layout with `pages` pages. */
  allowPages(pages: number): void {
    this.operationLimit = Math.max(
      MAX_OPERATIONS,
      Math.min(MAX_SCALED_OPERATIONS, pages * OPERATIONS_PER_PAGE)
    );
    this.contentLimit = Math.max(
      MAX_OUTPUT_BYTES,
      Math.min(MAX_SCALED_CONTENT_BYTES, pages * CONTENT_BYTES_PER_PAGE)
    );
  }
  reserveContent(bytes: number): void {
    this.contentBytes += bytes;
    if (this.contentBytes > this.contentLimit)
      throw new PdfWorkLimitError('content', this.contentLimit);
  }
  tick(count = 1): void {
    this.check();
    this.operations += count;
    if (this.operations > this.operationLimit)
      throw new PdfWorkLimitError('operations', this.operationLimit);
  }
  async yield(): Promise<void> {
    this.check();
    await new Promise<void>((resolve) => setImmediate(resolve));
    this.check();
  }
  report(
    code: string,
    message: string,
    pageIndex?: number,
    severity: PdfDiagnostic['severity'] = 'unsupported',
    origin?: Pick<PdfDiagnostic, 'originIndex' | 'originName'>
  ): void {
    const key = `${code}:${pageIndex ?? ''}:${origin?.originIndex ?? ''}:${message}`;
    if (this.seen.has(key)) return;
    if (this.diagnostics.length >= MAX_DIAGNOSTICS)
      throw new PdfWorkLimitError('diagnostics', MAX_DIAGNOSTICS);
    this.seen.add(key);
    this.diagnostics.push(
      Object.freeze({
        code,
        message,
        pageIndex,
        ...(pageIndex === undefined ? {} : { pageNumber: pageIndex + 1 }),
        severity,
        ...origin,
      })
    );
  }
}
/** The paint stages of one page that can report, in the order the diagnostics list them. */
const STAGES = ['chrome', 'warnings', 'decorations', 'text', 'text borders'] as const;
/**
 * Keeps diagnostics in stage order, then page order. Pages paint one at a time, but the public
 * list names the problems of one stage on every page before those of the next stage.
 */
export class DiagnosticStages {
  private readonly start: number;
  private readonly stageOf: number[] = [];
  constructor(private readonly work: Work) {
    this.start = work.diagnostics.length;
  }
  /** Assign the diagnostics since the last call to `stage`. */
  end(stage: (typeof STAGES)[number]): void {
    const rank = STAGES.indexOf(stage);
    while (this.start + this.stageOf.length < this.work.diagnostics.length) this.stageOf.push(rank);
  }
  sort(): void {
    const reported = this.work.diagnostics.splice(this.start);
    for (const rank of STAGES.keys())
      for (const [index, diagnostic] of reported.entries())
        if (this.stageOf[index] === rank) this.work.diagnostics.push(diagnostic);
  }
}
/** Content exceeds a processing budget. @public */
export class PdfWorkLimitError extends Error {
  readonly code = 'workLimitExceeded';
  constructor(
    /** Which work budget the conversion exceeded, when known. */
    readonly limitKind?: 'content' | 'operations' | 'diagnostics',
    /** The budget's value: bytes for `content`, a count otherwise. */
    readonly limit?: number
  ) {
    super(workLimitMessage(limitKind, limit));
    this.name = 'PdfWorkLimitError';
  }
}

function workLimitMessage(kind: PdfWorkLimitError['limitKind'], limit?: number): string {
  const of = limit === undefined ? '' : ` of ${limit}`;
  if (kind === 'content') return `PDF page content exceeds the work limit${of} bytes`;
  if (kind === 'operations') return `PDF drawing operations exceed the work limit${of}`;
  if (kind === 'diagnostics') return `PDF diagnostics exceed the limit${of}`;
  return 'PDF content, operations, or diagnostics exceed a work limit';
}

/** The message of a conversion that passed its `timeoutMs` deadline. */
export function timeLimitMessage(timeoutMs?: number): string {
  return `PDF conversion exceeds the time limit${timeoutMs === undefined ? '' : ` of ${timeoutMs} ms`} (timeoutMs)`;
}

/** Bound intermediate content before joining strings or allocating PDF streams. */
export class Commands extends Array<string> {
  constructor(private readonly work: Work) {
    super();
  }
  override push(...values: string[]): number {
    for (const value of values) this.work.reserveContent(value.length + 1);
    return super.push(...values);
  }
  override unshift(...values: string[]): number {
    for (const value of values) this.work.reserveContent(value.length + 1);
    return super.unshift(...values);
  }
  /**
   * Join neighboring commands into one string. An empty command, from a span without ink, stays
   * its own entry: page layers keep it as an empty line, and a drawing group leaves it out. The
   * joined text, the entries a consumer can filter, and the reserved content stay the same.
   */
  compact(): void {
    let kept = 0;
    let run: string[] = [];
    const join = (): void => {
      if (run.length > 0) this[kept++] = run.join('\n');
      run = [];
    };
    // Each write lands at or before the entry just read.
    for (let index = 0; index < this.length; index += 1) {
      const command = this[index]!;
      if (command !== '') {
        run.push(command);
        continue;
      }
      join();
      this[kept++] = command;
    }
    join();
    this.length = kept;
  }
}
