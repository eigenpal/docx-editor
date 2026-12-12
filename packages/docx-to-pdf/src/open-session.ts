/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import {
  createPackagedFileFetch,
  fontSubstitutionNotice,
  openFontBackedDocumentForExport,
  type OpenFontBackedDocumentForExportOptions,
  type OpenFontBackedDocumentForExportResult,
} from '@docx-editor.dev/core/export';
import { HARD_MAX_FONT_BYTES } from '@docx-editor.dev/core/layout';
import { installDrawing } from '@docx-editor.dev/pro/drawing';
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

// A substitution warning must never suppress a later coverage error in the same worker.
let warnedAboutSubstitution = false;
let reportedMissingFamily = false;

/**
 * Open a document the way `exportPdf` does: the same font origins in the same order, the
 * same fallback faces, the same display mode. The exporter and the development tools that
 * read layout records share this, so a tool sees exactly the layout the PDF is painted from.
 */
export async function openExportSession(
  source: Uint8Array,
  options: SessionOptions,
  signal?: AbortSignal,
  /** `exportPdf` owns its session, paints the layout once, and does not change it. */
  mode: 'session' | 'export' | 'warmup' = 'session'
): Promise<OpenFontBackedDocumentForExportResult> {
  // Charts and DrawingML diagram layout paint in every export. Automatic hyphenation
  // (`w:autoHyphenation`) uses the provider that the host installed with `installHyphenation()`
  // and its `patterns`; the export waits for the patterns that it needs. Without a provider,
  // words stay whole and the export reports nothing, as for a language without patterns:
  // `inspectHyphenationSupport()` tells a host that the document needs hyphenation.
  installDrawing();
  const { fonts, fallbackFonts, lastResortFonts, useSystemFonts = true, ...core } = options;
  const origins: OpenFontBackedDocumentForExportOptions['fonts'] = [
    ...(fonts ? (Array.isArray(fonts) ? fonts : [fonts]) : []),
    ...(useSystemFonts ? [installedFonts] : []),
    bundledFonts,
    ...(fallbackFonts ? (Array.isArray(fallbackFonts) ? fallbackFonts : [fallbackFonts]) : []),
    supplementalFonts,
    cjkFonts,
  ];
  const opened = await openFontBackedDocumentForExport(source, {
    ...core,
    documentLigatures: options.documentLigatures ?? true,
    signal,
    displayMode: options.displayMode ?? 'all-markup',
    // Installed CJK faces such as SimSun and PMingLiU ship as 17 to 37 MB collections; the
    // editor's 16 MiB default would drop them for a substitute with other metrics.
    fontShaping: exportFontShaping(options),
    reuseAcrossRevisions: false,
    ...(mode !== 'session' ? { singleReaderLayout: true } : {}),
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
  // ECMA-376 §17.3.2.26 w:rFonts (CT_Fonts) names run fonts. Substitutes can change layout.
  if (
    opened.ok &&
    mode !== 'warmup' &&
    (!warnedAboutSubstitution || !reportedMissingFamily) &&
    ![fonts, fallbackFonts, lastResortFonts].flat().some(Boolean)
  ) {
    const { families, requestedFamilies, defaultFamily } = opened.session.fontResolution;
    // Core checks the default family even when every run names another font.
    // A compatible substitute for that extra entry alone needs no setup warning.
    const includeDefault =
      requestedFamilies.length === 0 ||
      requestedFamilies.some((name) => name.toLowerCase() === defaultFamily.toLowerCase());
    // Script fallbacks can cover a family even when its original faces are unavailable.
    const unresolved = families.some(
      (family) => family.coverage === 'none' && !fontSubstitutionNotice(family)?.scriptFallback
    );
    const help =
      'PDF page breaks may change. Check result.fontResolution. ' +
      'Pass local fonts in `fonts`. For online fallback, use `fallbackFonts: googleFonts()` from @docx-editor.dev/fonts/google.';
    if (unresolved && !reportedMissingFamily) {
      reportedMissingFamily = true;
      console.error('[docx-to-pdf] A requested font family is unavailable. ' + help);
    } else if (
      !unresolved &&
      !warnedAboutSubstitution &&
      families.some(
        (family) =>
          family.coverage !== 'complete' ||
          ((includeDefault || family.family !== defaultFamily) &&
            family.faces.some((face) => face.via === 'substitution'))
      )
    ) {
      warnedAboutSubstitution = true;
      console.warn(
        '[docx-to-pdf] The default fonts do not match every requested family and style. ' + help
      );
    }
  }
  return opened;
}
