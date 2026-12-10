/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import {
  createPackagedFileFetch,
  openFontBackedDocumentForExport,
  type OpenFontBackedDocumentForExportOptions,
  type OpenFontBackedDocumentForExportResult,
} from '@docx-editor.dev/core/export';
import { HARD_MAX_FONT_BYTES, hyphenationProviderInstalled } from '@docx-editor.dev/core/layout';
import { installDrawing } from '@docx-editor.dev/pro/drawing';
import { installHyphenation } from '@docx-editor.dev/pro/hyphenation';
import { FONT_ASSET_ROOT, packagedFonts } from '@docx-editor.dev/fonts';
import {
  cjkFonts,
  installedFonts,
  standInFonts,
  supplementalFonts,
  PDF_GLYPH_FALLBACKS,
} from './font-provisioning.ts';
import type { PdfExportOptions } from './types.ts';

const bundledFonts = packagedFonts({
  install: false,
  fetcher: createPackagedFileFetch({
    trustedRoot: new URL('./', FONT_ASSET_ROOT),
    maxBytes: HARD_MAX_FONT_BYTES,
  }),
});

/** Per-face shaping ceiling for PDF export, below the engine's 64 MiB hard maximum. */
export const PDF_MAX_SHAPING_FONT_BYTES = 40 * 1024 * 1024;

/** The caller's shaping limits, with the PDF export default for any limit left out. */
export function exportFontShaping(
  options: Pick<SessionOptions, 'fontShaping'>
): NonNullable<SessionOptions['fontShaping']> {
  return {
    ...options.fontShaping,
    maxFontBytes: options.fontShaping?.maxFontBytes ?? PDF_MAX_SHAPING_FONT_BYTES,
  };
}

/** The export options that shape the session, without the ones that shape the PDF. */
export type SessionOptions = Omit<
  PdfExportOptions,
  'comments' | 'fidelityPolicy' | 'timeoutMs' | 'maxOutputBytes' | 'maxPages'
>;

/**
 * Open a document the way `exportPdf` does: the same font origins in the same order, the
 * same fallback faces, the same display mode. The exporter and the development tools that
 * read layout records share this, so a tool sees exactly the layout the PDF is painted from.
 */
export function openExportSession(
  source: Uint8Array,
  options: SessionOptions,
  signal?: AbortSignal,
  /** `exportPdf` owns its session, paints the layout once, and does not change it. */
  singleReaderLayout = false
): Promise<OpenFontBackedDocumentForExportResult> {
  // Charts and DrawingML diagram layout paint in every export. Documents that turn on automatic
  // hyphenation (`w:autoHyphenation`) hyphenate their Danish, German, and Norwegian text; the
  // export waits for the patterns that it needs. A provider that the host installed, for
  // example with its own `patterns`, stays in place.
  installDrawing();
  if (!hyphenationProviderInstalled()) void installHyphenation();
  const { fonts, fallbackFonts, lastResortFonts, useSystemFonts = true, ...core } = options;
  const origins: OpenFontBackedDocumentForExportOptions['fonts'] = [
    ...(fonts ? (Array.isArray(fonts) ? fonts : [fonts]) : []),
    ...(useSystemFonts ? [installedFonts] : []),
    bundledFonts,
    ...(fallbackFonts ? (Array.isArray(fallbackFonts) ? fallbackFonts : [fallbackFonts]) : []),
    supplementalFonts,
    cjkFonts,
  ];
  return openFontBackedDocumentForExport(source, {
    ...core,
    documentLigatures: options.documentLigatures ?? true,
    signal,
    displayMode: options.displayMode ?? 'all-markup',
    // Installed CJK faces such as SimSun and PMingLiU ship as 17 to 37 MB collections; the
    // editor's 16 MiB default would drop them for a substitute with other metrics.
    fontShaping: exportFontShaping(options),
    reuseAcrossRevisions: false,
    ...(singleReaderLayout ? { singleReaderLayout } : {}),
    // Every packaged fallback face is on offer. They are read lazily, only when a family the
    // document uses needs one, so offering the whole list costs a plain Latin document nothing.
    glyphFallbacks: options.glyphFallbacks ?? PDF_GLYPH_FALLBACKS,
    fonts: origins,
    // After the document's own embedded fonts: a stand-in for what nothing else covers.
    lastResortFonts: [
      ...(lastResortFonts
        ? Array.isArray(lastResortFonts)
          ? lastResortFonts
          : [lastResortFonts]
        : []),
      standInFonts,
    ],
  });
}
