/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The deployment compiler checks this file without the root tsconfig.
// Load the workspace types, including the Node declarations for this handler.
/// <reference types="bun" />

/**
 * `POST /api/convert` for the combined demo deployment.
 *
 * The DOCX to PDF demo at `/docx-to-pdf/` posts its document here, exactly as it posts to the
 * local demo server in `examples/docx-to-pdf/server.mjs`. The conversion runs in Node because
 * the exporter resolves font files through `node:fs`; this function is that Node.
 *
 * It keeps the local server's contract and its limits: a 20 MiB upload (the function's own
 * bound; the platform accepts larger bodies), a 60 second deadline,
 * one conversion at a time, and no retention of the upload or the result. Two things differ
 * because a function has no worker to hand the work to. The conversion runs in this process,
 * so its memory ceiling is the function's own, set in `vercel.json`; and "one at a time" is
 * per instance, a second request arriving while one runs is refused with 503 as the local
 * server does, so one instance never lays out two documents at once. The platform's own
 * concurrency limit bounds how many instances run; this function does not add a global lock. The request must carry
 * an `Origin` that matches the host: this endpoint exists for the demo page, and a browser
 * always sends `Origin` on a `POST`, so a request without one is not the page.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolveRevisionMarkup, type ResolvedRevisionMarkup } from '@docx-editor.dev/core/editor';
import { fileURLToPath } from 'node:url';
import { localEmojiFonts } from '@docx-editor.dev/fonts/server/node';
import { exportPdf } from '@docx-editor.dev/docx-to-pdf';
import { installHyphenation } from '@docx-editor.dev/pro/hyphenation';

// The export hyphenates with the same patterns as the demo editors, so the PDF breaks its lines
// as the editor does. The exporter installs no hyphenation of its own. Each specifier is a
// literal, so the function bundle traces the three pattern modules.
const norwegian = () => import('@docx-editor.dev/hyphenation-patterns/no');
void installHyphenation({
  patterns: {
    da: () => import('@docx-editor.dev/hyphenation-patterns/da'),
    de: () => import('@docx-editor.dev/hyphenation-patterns/de'),
    nb: norwegian,
    nn: norwegian,
    no: norwegian,
  },
});

const emoji = localEmojiFonts(fileURLToPath(new URL('../.cache/pdf/emoji/', import.meta.url)));
const MAX_UPLOAD = 20 * 1024 * 1024;
const DEADLINE_MS = 60_000;

/** Time the function may hold the request; the exporter's own deadline is shorter. */
export const maxDuration = 90;
/** The body is the DOCX bytes; the platform must not parse it. */
export const config = { api: { bodyParser: false } };

/** One conversion per instance. Fluid Compute reuses an instance, so this is real. */
let active = false;

function json(res: ServerResponse, status: number, value: unknown): void {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) {
    res.end(JSON.stringify({ type: 'result', status, ...(value as object) }) + '\n');
    return;
  }
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

async function readBody(req: IncomingMessage): Promise<Uint8Array | null> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    const bytes = chunk as Buffer;
    length += bytes.length;
    if (length > MAX_UPLOAD) return null;
    chunks.push(bytes);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== 'POST') return json(res, 405, { message: 'Use POST.' });
  const host = req.headers.host ?? '';
  const origin = req.headers.origin;
  // Required, not merely checked when present: the demo page is the only client, and a
  // browser sends `Origin` on every `POST`. A request without it is not the page.
  if (!origin || (origin !== `https://${host}` && origin !== `http://${host}`))
    return json(res, 403, { message: 'Use the same-origin demo.' });
  const url = new URL(req.url ?? '/', `https://${host || 'localhost'}`);
  const displayMode = url.searchParams.get('displayMode') ?? 'proposed';
  const comments = url.searchParams.get('comments') ?? 'true';
  const fidelityPolicy = url.searchParams.get('fidelityPolicy') ?? 'best-effort';
  if (
    !['proposed', 'original', 'all-markup', 'simple-markup'].includes(displayMode) ||
    !['true', 'false'].includes(comments) ||
    !['strict', 'best-effort'].includes(fidelityPolicy)
  )
    return json(res, 400, { message: 'Invalid conversion option.' });
  let revisionMarkup: ResolvedRevisionMarkup | undefined;
  const markupHeader = req.headers['x-revision-markup'];
  if (markupHeader !== undefined) {
    if (typeof markupHeader !== 'string' || markupHeader.length > 4096)
      return json(res, 400, { message: 'Invalid revision markup settings.' });
    try {
      revisionMarkup = resolveRevisionMarkup(JSON.parse(markupHeader));
    } catch {
      return json(res, 400, { message: 'Invalid revision markup settings.' });
    }
  }
  let revisionAuthorSlots: Readonly<Record<string, number>> | undefined;
  const authorHeader = req.headers['x-revision-authors'];
  if (authorHeader !== undefined) {
    try {
      if (typeof authorHeader !== 'string' || authorHeader.length > 8192) throw new TypeError();
      const authors: unknown = JSON.parse(decodeURIComponent(authorHeader));
      if (!authors || typeof authors !== 'object' || Array.isArray(authors)) throw new TypeError();
      if (
        Object.values(authors).some(
          (slot) => typeof slot !== 'number' || !Number.isSafeInteger(slot) || slot < 0
        )
      )
        throw new TypeError();
      revisionAuthorSlots = Object.freeze(Object.fromEntries(Object.entries(authors)));
    } catch {
      return json(res, 400, { message: 'Invalid revision author slots.' });
    }
  }
  if (Number(req.headers['content-length']) > MAX_UPLOAD)
    return json(res, 413, { message: 'Upload limit is 20 MiB.' });
  if (active)
    return json(res, 503, { message: 'A conversion is already running. Retry when it finishes.' });
  active = true;
  try {
    const bytes = await readBody(req);
    if (bytes === null) return json(res, 413, { message: 'Upload limit is 20 MiB.' });
    if (bytes.byteLength === 0) return json(res, 400, { message: 'Choose a DOCX file.' });
    // This host converts in-process, so it reports generation without inventing a worker phase.
    if (req.headers.accept?.includes('application/x-ndjson')) {
      res.writeHead(200, {
        'Content-Type': 'application/x-ndjson',
        'Cache-Control': 'no-store, no-transform',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders();
      res.write(JSON.stringify({ type: 'progress', phase: 'generating' }) + '\n');
    }
    const generationStarted = performance.now();
    const result = await exportPdf(bytes, {
      fallbackFonts: emoji,
      displayMode: displayMode as 'proposed' | 'original' | 'all-markup' | 'simple-markup',
      comments: comments === 'true',
      revisionMarkup,
      revisionAuthorSlots,
      fidelityPolicy: fidelityPolicy as 'strict' | 'best-effort',
      timeoutMs: DEADLINE_MS,
      // Use only packaged fonts and the local emoji mirror.
      useSystemFonts: false,
    });
    return json(res, 200, {
      ok: true,
      pdf: Buffer.from(result.bytes).toString('base64'),
      pageCount: result.pageCount,
      diagnostics: result.diagnostics,
      timings: { generationMs: performance.now() - generationStarted },
    });
  } catch (error) {
    const failure = pdfFailureResponse(error);
    return json(res, failure.status, failure.body);
  } finally {
    active = false;
  }
}

/** Fixed public failure responses; never return raw exception messages. */
export function pdfFailureResponse(error: unknown): {
  status: number;
  body: Record<string, unknown>;
} {
  const response = (status: number, body: Record<string, unknown>) => ({ status, body });
  const name = error instanceof Error ? error.name : 'Error';
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  // The same shape the local demo server sends. Every message here is fixed text: an open
  // failure's own message names the zip entry that failed, which is the upload's to choose,
  // and the diagnostics are the writer's own codes and wording.
  if (name === 'PdfFidelityError')
    return response(422, {
      ok: false,
      error: name,
      message: 'The document has content this converter cannot reproduce exactly.',
      diagnostics: (error as { diagnostics?: unknown }).diagnostics ?? [],
    });
  if (name === 'PdfDocumentOpenError')
    return response(400, {
      ok: false,
      error: name,
      message: 'The file is not a DOCX this converter can open.',
    });
  if (name === 'ExportResourceError' && code === 'timedOut')
    return response(408, { ok: false, error: name, message: 'Conversion exceeded 60 seconds.' });
  if (
    ['RangeError', 'PdfWorkLimitError', 'PdfPageLimitError', 'PdfOutputLimitError'].includes(name)
  )
    return response(507, {
      ok: false,
      error: name,
      message: 'The document is larger than this demo converts. Convert a smaller document.',
    });
  return response(500, { ok: false, error: name, message: 'The conversion failed.' });
}
