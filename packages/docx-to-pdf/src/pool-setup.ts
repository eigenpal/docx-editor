/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Work a thread does one time before its first document: load options, warm the converter.
import { blankDocumentBytes } from '@docx-editor.dev/core/editor';
import { convertPdf } from './export-pdf.ts';
import { POOL_REFUSED_OPTION_NAMES, toError } from './pool-protocol.ts';
import type { PdfExportOptions } from './types.ts';

let warm: Promise<void> | undefined;

/**
 * Do the one-time work of the first conversion before a request needs it.
 *
 * The first conversion in a thread compiles the converter, starts the text shaper, reads the
 * font index, and loads the default fonts. This function converts one empty document, so a later
 * call to `exportPdf` in the same thread starts warm. Call it when a server or a serverless
 * instance starts. It never rejects: a failed warm-up leaves the first conversion to do the
 * work and to report the error.
 *
 * The warm-up happens one time in each thread. Calls after the first return the first call's
 * promise and ignore their own options, so the first call's options are used. Pass the font
 * options that your conversions use, so the same font sources load.
 * @public
 */
export function warmUpPdfExport(options: PdfExportOptions = {}): Promise<void> {
  warm ??= convertPdf(
    blankDocumentBytes(),
    {
      ...options,
      signal: undefined,
      fidelityPolicy: 'best-effort',
      comments: false,
    },
    'warmup'
  ).then(
    () => undefined,
    () => undefined
  );
  return warm;
}

/**
 * The export options a pool's options module gives. The module's default export is an options
 * object, or a function that returns one. It runs in each thread that converts documents.
 */
export async function loadPoolOptionsModule(url: string | undefined): Promise<PdfExportOptions> {
  if (url === undefined) return {};
  let value: unknown;
  try {
    const loaded = (await import(url)) as { default?: unknown };
    // A CommonJS module arrives as `{ default: module.exports }`, and a transpiled one nests again.
    value = loaded.default;
    if (value && typeof value === 'object' && 'default' in value)
      value = (value as { default: unknown }).default;
    if (typeof value === 'function') value = await (value as () => unknown)();
  } catch (error) {
    // The module's own error, as an `Error`, so it is the same in a worker and in this thread.
    throw toError(error);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new TypeError(
      'optionsModule must have a default export that is an options object or a function that returns one'
    );
  for (const name of POOL_REFUSED_OPTION_NAMES)
    if ((value as Record<string, unknown>)[name] !== undefined)
      throw new TypeError(`${name} is not supported by the PDF export pool`);
  return value as PdfExportOptions;
}
