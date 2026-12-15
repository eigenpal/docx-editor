import {
  checkExportAbort,
  extractMedia,
  imageOptions,
  resolveMedia,
  withExportAbort,
} from './media-extract.ts';
import { resolveChartFallbacks } from './markdown-media.ts';
import type { MarkdownImageData, MarkdownProjectionOptions } from './media-types.ts';
export type {
  MarkdownImageData,
  MarkdownImageAsset,
  MarkdownImageOccurrence,
  MarkdownImageOptions,
  MarkdownProjectionOptions,
} from './media-types.ts';
export { MarkdownMediaError, MarkdownBundleError } from './media-errors.ts';
export { toMarkdownJSON, createMarkdownZip } from './markdown-bundle.ts';
export type { MarkdownJSONResult, MarkdownJSONImage } from './markdown-bundle.ts';
/**
 * Server-first DOCX to Markdown conversion over the shared semantic layout engine.
 *
 * @packageDocumentation
 * @public
 */
import {
  acquireSharedExportShaping,
  createPackagedFileFetch,
  ExportResourceError,
  fontCoverageMessage,
  fontFailureText,
  fontSubstitutionNotice,
  openFontBackedDocumentForExport,
  openDocumentForExport as openCoreDocumentForExport,
  type ExportDocumentSource,
  type ExportFontResolutionReport,
  type ExportSemanticLayout,
  type ExportSession,
  type OpenDocumentForExportResult,
  type OpenFontBackedDocumentForExportResult,
} from '@docx-editor.dev/core/export';
import {
  HARD_MAX_FONT_BYTES,
  reportsSubstitution,
  namedFallbackFontResolver,
  prepareLayoutFontConfiguration,
  standInFontResolver,
  type FallbackFaceReader,
  type LayoutFontConfiguration,
  type PreparedLayoutFontConfiguration,
} from '@docx-editor.dev/core/layout';
import {
  describeDocumentRejection,
  type HeadlessDocumentRejection,
} from '@docx-editor.dev/core/store';
import { defineFontResolver } from '@docx-editor.dev/core/editor';
import { FONT_ASSET_ROOT, loadDefaultFonts, packagedFonts } from '@docx-editor.dev/fonts';
import { exportMarkdownLayout as translateMarkdownLayout } from './markdown.ts';
import type {
  MarkdownExportOptions,
  MarkdownExportResult,
  MarkdownFontOrigin,
  MarkdownFontsSource,
  OpenMarkdownDocumentForExportOptions,
} from './markdown-types.ts';
import { createSuccessfulValueCache, provisionWithExportDeadline } from './export-deadline.ts';

export { ExportResourceError } from '@docx-editor.dev/core/export';
export type { FontShapingOptions } from '@docx-editor.dev/core/layout';
export {
  forEachSemanticDrawing,
  HARD_MAX_AGGREGATE_FONT_BYTES,
  HARD_MAX_FONT_BYTES,
  HARD_MAX_FONT_SOURCES,
} from '@docx-editor.dev/core/layout';
export {
  createFontSource,
  customFonts,
  defineFontResolver,
  REVISION_MARKUP_COLORS,
} from '@docx-editor.dev/core/editor';
export type {
  CustomFontsOptions,
  CustomFontsResolver,
  FontConfigurationFragment,
  FontResolutionRequest,
  FontSubstituteTarget,
  FontUrlSource,
  LoadFontsRequest,
  LoadFontsResult,
} from '@docx-editor.dev/core/editor';
export {
  createPackagedFileFetch,
  type PackagedFileFetchOptions,
  type PackagedFileRead,
} from '@docx-editor.dev/core/export';
export type {
  ReviewDisplayMode,
  RevisionMarkupOptions,
  ResolvedRevisionMarkup,
  RevisionMarkupStyle,
  RevisionMarkupTextStyle,
  RevisionMarkupMark,
  RevisionDeletionMark,
  RevisionChangedLinesMark,
  RevisionMarkupColor,
  RevisionMarkupNamedColor,
} from '@docx-editor.dev/core/editor';

export type {
  ExportDestinationAnchor,
  ExportDestinationGeometry,
  ExportDocumentMetadata,
  ExportContentWarning,
  ExportDocumentSource,
  ExportDroppedEmbeddedFont,
  ExportFontFaceResolution,
  ExportFontFamilyResolution,
  ExportFontResolutionReport,
  FontOriginFailure,
  ExportSemanticLayout,
  ExportSession,
  OpenDocumentForExportOptions,
  OpenDocumentForExportResult,
  PreservedImageConverter,
} from '@docx-editor.dev/core/export';
export type {
  AnchoredDrawingLayoutFallback,
  FontRequest,
  FontSourceSubstitution,
  FontSubstitution,
  FontSubstituteMatch,
  SemanticArtifactRootStoryKind,
  SemanticArtifactStoryKind,
  SemanticCommentArtifactRecord,
  SemanticDrawingVisit,
  SemanticLayout,
  SemanticReviewArtifactOccurrence,
  SemanticReviewArtifactOccurrenceGeometry,
  SemanticReviewArtifactPosition,
  SemanticReviewArtifactRecord,
  SemanticReviewArtifactSource,
  SemanticTrackedChangeArtifactRecord,
  AnchoredDrawingRecord,
  DrawingAccessibility,
  DrawingChartPlotType,
  DrawingChartShownAs,
  DrawingChartSummary,
  DrawingGeometry,
  DrawingGroupPictureLayerRecord,
  DrawingGroupPictureRecord,
  DrawingHorizontalReferenceFrame,
  DrawingPlaceholderKind,
  DrawingRegionCuts,
  DrawingTransform,
  DrawingVerticalReferenceFrame,
  GroupTextboxStoryRecord,
  ImageWrapTarget,
  InlineDrawingRecord,
  LayoutBox,
  PictureFrameEffects,
  RevisionAttribution,
  RevisionDisplayMode,
  ShapeReflection,
  SourceCrop,
  TextboxOutlineProjection,
  TextboxStoryLayout,
  TextMeasurer,
  VectorShapePoint,
  VectorShapeProjection,
} from '@docx-editor.dev/core/layout';
export type {
  HeadlessDocumentRejection,
  HeadlessDocumentView,
  ImageDecodePort,
  ImageResourceState,
} from '@docx-editor.dev/core/store';
export type {
  MarkdownExportOptions,
  MarkdownExportResult,
  MarkdownFontOrigin,
  MarkdownFontsSource,
  MarkdownPage,
  MarkdownWarning,
  MarkdownPaginationInfo,
  OpenMarkdownDocumentForExportOptions,
} from './markdown-types.ts';
export type {
  MarkdownComment,
  MarkdownReviewCoverage,
  MarkdownReviewArtifact,
  MarkdownReviewBinding,
  MarkdownReviewOccurrence,
  MarkdownReviewProjection,
  MarkdownReviewRange,
  MarkdownReviewRangePrecision,
  MarkdownReviewUnmappedReason,
  MarkdownTrackedChange,
} from './markdown-review-bindings.ts';

/** Typed one-shot failure for bytes that cannot be opened as a supported DOCX. @public */
export class DocumentOpenError extends Error {
  constructor(
    readonly reason: HeadlessDocumentRejection | 'aborted',
    readonly detail?: string
  ) {
    super(
      `Unable to open DOCX for export: ${
        reason === 'aborted'
          ? `the caller aborted the conversion (aborted)${detail ? `: ${detail}` : ''}`
          : describeDocumentRejection(reason, detail)
      }`
    );
    this.name = 'DocumentOpenError';
  }
}

// FONT_ASSET_ROOT is the directory the fonts package already resolves for each face.
// Guessing `fonts/assets` from this package breaks pnpm, Yarn PnP, and nested installs:
// Node reports `import.meta.url` through the real path, and Core compares that prefix
// before its realpath-aware reader. Browser bundlers rewrite those face URLs to HTTP;
// HTTP fetches skip the file reader, so this root is Node-only.
const packagedFileFetch =
  FONT_ASSET_ROOT.protocol === 'file:'
    ? createPackagedFileFetch({
        trustedRoot: new URL('./', FONT_ASSET_ROOT),
        maxBytes: HARD_MAX_FONT_BYTES,
      })
    : fetch;

interface DefaultExportFonts {
  readonly configuration: PreparedLayoutFontConfiguration;
}

const defaultFonts = createSuccessfulValueCache(async (signal): Promise<DefaultExportFonts> => {
  const fragment = await loadDefaultFonts({ fetcher: packagedFileFetch, signal });
  if (fragment.failures.length > 0 || fragment.sources.length === 0) {
    const detail = fragment.failures
      .map((failure) => `${failure.file}: ${failure.diagnostic}`)
      .join('; ');
    throw new Error(
      `Unable to provision packaged fonts for headless export${detail ? `: ${detail}` : ''}`
    );
  }
  const configuration = Object.freeze({
    epoch: 1,
    maxFontBytes: HARD_MAX_FONT_BYTES,
    sources: fragment.sources,
    substitutions: fragment.substitutions,
    defaultFont: Object.freeze({ family: 'Calibri', sizeHalfPoints: 22 }),
  }) satisfies LayoutFontConfiguration;
  const prepared = prepareLayoutFontConfiguration(configuration);
  return Object.freeze({
    configuration: prepared,
  });
});

const resolvePackagedFonts = packagedFonts({
  fetcher: packagedFileFetch,
  // The converter has no glyph fallback chain, so it serves none of its faces. It lays text
  // out as an editor does whose host passes the same option.
  fallbackFaces: false,
  // Core reports returned fragment failures without discarding successfully loaded faces.
  onFailure() {},
});
const packagedExportFonts = defineFontResolver(async (request) => {
  const fragment = await resolvePackagedFonts(request);
  return {
    ...fragment,
    failures: fragment.failures.map(
      (failure) =>
        new Error(
          `Unable to load bundled font ${failure.file}: ${failure.diagnostic}. ` +
            'In Next.js, add the converter, core, and fonts packages to serverExternalPackages.'
        )
    ),
  };
});

/**
 * Reads the packaged fallback faces under their own family names, for the shared font fallback
 * rules. The editor and PDF export apply the same rules, so a family that no source supplies
 * takes the same fallback face in each of them.
 */
const readPackagedFallbackFaces: FallbackFaceReader = async (families, signal, faces) => {
  const wanted = new Set([...families].map((family) => family.toLowerCase()));
  const fragment = await resolvePackagedFonts({
    families: [...families],
    defaultFamily: 'Calibri',
    ...(signal ? { signal } : {}),
    ...(faces ? { faces } : {}),
  });
  return fragment.sources.filter((source) => wanted.has(source.request.family.toLowerCase()));
};
const namedFallbackFonts = namedFallbackFontResolver(readPackagedFallbackFaces);
const standInFonts = standInFontResolver(readPackagedFallbackFaces);

function isByteSource(source: ExportDocumentSource): source is Uint8Array {
  return ArrayBuffer.isView(source);
}

function fontOrigins(source: MarkdownFontsSource | undefined): readonly MarkdownFontOrigin[] {
  if (source === undefined) return [];
  return Array.isArray(source) ? source : [source as MarkdownFontOrigin];
}

/** Reusable Markdown session with the font evidence captured while it opened. @public */
export interface MarkdownExportSession extends ExportSession {
  /**
   * Non-null for document-aware byte sessions opened by Markdown or Core; null for detached
   * layouts, caller-supplied measurers, ordinary Core sessions, and live shared-shaping sessions.
   */
  readonly fontResolution: ExportFontResolutionReport | null;
}

/** Open result whose successful session retains its structured font-resolution report. @public */
export type OpenMarkdownDocumentForExportResult =
  | { readonly ok: true; readonly session: MarkdownExportSession }
  | Exclude<OpenDocumentForExportResult, { readonly ok: true }>;

function markdownSession(
  session: ExportSession,
  fontResolution: ExportFontResolutionReport | null
): MarkdownExportSession {
  return Object.freeze({
    fontResolution,
    layout: () => session.layout(),
    layoutFor: (displayMode: Parameters<ExportSession['layoutFor']>[0]) =>
      session.layoutFor(displayMode),
    validatedImageBytes: (drawing: Parameters<ExportSession['validatedImageBytes']>[0]) =>
      session.validatedImageBytes(drawing),
    ...(session.chartFallbackResource
      ? { chartFallbackResource: session.chartFallbackResource.bind(session) }
      : {}),
    dispose: () => session.dispose(),
  });
}

function markdownOpenResult(
  result: OpenDocumentForExportResult,
  fontResolution: ExportFontResolutionReport | null
): OpenMarkdownDocumentForExportResult {
  return result.ok
    ? { ok: true, session: markdownSession(result.session, fontResolution) }
    : result;
}

function markdownFontBackedOpenResult(
  result: OpenFontBackedDocumentForExportResult
): OpenMarkdownDocumentForExportResult {
  return result.ok ? { ok: true, session: result.session } : result;
}

function withFontResolution(
  result: MarkdownExportResult,
  fontResolution: ExportFontResolutionReport | null
): MarkdownExportResult {
  const warnings = [...result.warnings];
  // One warning for each distinct failure: a source can report the same failure per face.
  const failures = new Set(
    (fontResolution?.originFailures ?? []).map(
      (failure) => `A font source failed: ${fontFailureText(failure.cause)}`
    )
  );
  for (const message of failures)
    warnings.push(Object.freeze({ code: 'font-origin-failed' as const, message }));
  for (const family of fontResolution?.families ?? []) {
    // The same rule and text as PDF conversion and the editor's font notice. A script fallback
    // face (CJK, mathematics, symbol, Arabic, or emoji) gets no warning: Markdown warnings have
    // no severity, PDF reports it as `information`, and both strict policies accept it.
    const notice = fontSubstitutionNotice(family);
    if (notice?.scriptFallback) continue;
    if (notice) {
      warnings.push(Object.freeze({ code: 'font-substitution' as const, message: notice.message }));
      continue;
    }
    const coverage = fontCoverageMessage(family);
    if (coverage)
      warnings.push(Object.freeze({ code: 'incomplete-font' as const, message: coverage }));
  }
  return Object.freeze({ ...result, fontResolution, warnings: Object.freeze(warnings) });
}

// A substitution warning must never suppress a later coverage error in the same worker.
let warnedAboutSubstitution = false;
let reportedMissingFamily = false;

/** Open a reusable export session with packaged fonts and HarfBuzz shaping by default. @public */
export async function openDocumentForExport(
  source: ExportDocumentSource,
  options: OpenMarkdownDocumentForExportOptions = {}
): Promise<OpenMarkdownDocumentForExportResult> {
  const {
    fonts: _fonts,
    fallbackFonts: _fallbackFonts,
    fontShaping: requestedExecution,
    ...coreOptions
  } = options;
  const fontShaping =
    requestedExecution === undefined
      ? undefined
      : Object.freeze({ maxFontBytes: requestedExecution.maxFontBytes });
  if (options.measurer) {
    if (
      options.fontPolicy !== undefined ||
      options.onFontResolution !== undefined ||
      fontShaping !== undefined
    ) {
      throw new TypeError(
        'fontPolicy, onFontResolution and fontShaping cannot verify a caller-supplied measurer; ' +
          'omit measurer to use document-aware Core font resolution'
      );
    }
    return markdownOpenResult(await openCoreDocumentForExport(source, coreOptions), null);
  }
  const callerFonts = fontOrigins(options.fonts);
  const missingFonts = fontOrigins(options.fallbackFonts);
  if (isByteSource(source)) {
    if (options.reuseAcrossRevisions === true) {
      throw new TypeError(
        'reuseAcrossRevisions requires a live view or caller-supplied measurer; ' +
          'document-aware byte sessions are immutable'
      );
    }
    const opened = await openFontBackedDocumentForExport(source, {
      ...coreOptions,
      reuseAcrossRevisions: false,
      fonts: [...callerFonts, packagedExportFonts, ...missingFonts, namedFallbackFonts],
      // After the document's embedded fonts, so a stand-in never replaces one of them.
      lastResortFonts: [standInFonts],
      // A family in a generic stand-in face has another font's widths: report it uncovered.
      reportsStandIn: reportsSubstitution,
      fontShaping,
      onFontResolution: options.onFontResolution,
    });
    // ECMA-376 §17.3.2.26 w:rFonts (CT_Fonts) names run fonts. Substitutes can change layout.
    if (
      opened.ok &&
      (!warnedAboutSubstitution || !reportedMissingFamily) &&
      !callerFonts.some(Boolean) &&
      !missingFonts.some(Boolean)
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
        'Markdown page references may change. Check result.fontResolution. ' +
        'Pass local fonts in `fonts`. For online fallback, use `fallbackFonts: googleFonts()` from @docx-editor.dev/fonts/google.';
      if (unresolved && !reportedMissingFamily) {
        reportedMissingFamily = true;
        console.error('[docx-to-markdown] A requested font family is unavailable. ' + help);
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
          '[docx-to-markdown] The default fonts do not match every requested family and style. ' +
            help
        );
      }
    }
    return markdownFontBackedOpenResult(opened);
  }
  if (callerFonts.length > 0 || missingFonts.length > 0) {
    throw new TypeError(
      'fonts and fallbackFonts require immutable DOCX bytes; pass a revision-stable measurer ' +
        'when exporting a live HeadlessDocumentView'
    );
  }
  if (options.fontPolicy !== undefined || options.onFontResolution !== undefined) {
    throw new TypeError(
      'fontPolicy and onFontResolution require document-aware font resolution from immutable ' +
        'DOCX bytes; pass a revision-stable measurer when exporting a live HeadlessDocumentView'
    );
  }
  // A live view cannot be safely reopened around asynchronous document-aware font origins.
  // Keep its process-static shaping snapshot stable across revisions; fidelity-sensitive hosts
  // should pass the exact measurer already used by their editor.
  const shared = await provisionWithExportDeadline(
    (signal) =>
      defaultFonts(signal).then((loaded) =>
        acquireSharedExportShaping(loaded.configuration, undefined, fontShaping)
      ),
    options
  );
  return markdownOpenResult(
    await openCoreDocumentForExport(source, {
      ...coreOptions,
      reuseAcrossRevisions: options.reuseAcrossRevisions,
      measurer: shared.createMeasurer(),
      producer: options.producer ?? shared.producer,
    }),
    null
  );
}

/** Translate an existing shared export session without reopening or re-laying out it. @public */
export async function exportMarkdownFrom(
  session: ExportSession,
  options: MarkdownProjectionOptions = {}
): Promise<MarkdownExportResult> {
  const images = imageOptions(options);
  const layout = await withExportAbort(() => session.layout(), options.signal);
  checkExportAbort(options.signal);
  if (images) await withExportAbort(() => resolveChartFallbacks(layout, session), options.signal);
  const data = extractMedia(layout, session, images);
  const media = images ? await resolveMedia(data, options) : undefined;
  const result = translateMarkdownLayout(layout, media, images?.syntax);
  return withFontResolution(
    result,
    'fontResolution' in session
      ? (session as MarkdownExportSession).fontResolution
      : result.fontResolution
  );
}

/** Translate a detached immutable core layout after its producer session is disposed. @public */
export function exportMarkdownLayout(layout: ExportSemanticLayout): MarkdownExportResult {
  return translateMarkdownLayout(layout);
}

/**
 * Let the runtime drop the objects that `WeakRef` creation and `deref()` keep alive for the
 * current job. The engine caches use `WeakRef`, and the runtime keeps each target strongly until
 * the microtask checkpoint ends, not until the export returns. An export of in-memory bytes runs
 * entirely in microtasks, so without a task boundary every disposed document tree and the caches
 * keyed by it stay live, and back-to-back exports add about 200 MB each. A timer callback runs
 * after the checkpoint on every host, so it releases them before the next export starts.
 */
function releaseKeptWeakRefTargets(): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/** Convert untrusted DOCX bytes with Node-safe resource and shaping defaults. @public */
export async function exportMarkdown(
  source: ExportDocumentSource,
  options: MarkdownExportOptions = {}
): Promise<MarkdownExportResult> {
  const images = imageOptions(options);
  checkExportAbort(options.signal);
  const { images: _images, ...openOptions } = options;
  const opened = await openDocumentForExport(source, openOptions);
  if (!opened.ok) {
    if (opened.reason === 'aborted') {
      throw new ExportResourceError('aborted', 'Export was aborted before layout', {
        cause: options.signal?.reason,
      });
    }
    throw new DocumentOpenError(opened.reason, opened.detail);
  }
  let layout: ExportSemanticLayout;
  let data: readonly MarkdownImageData[];
  try {
    layout = await opened.session.layout();
    checkExportAbort(options.signal);
    if (images) {
      const session = opened.session;
      await withExportAbort(() => resolveChartFallbacks(layout, session), options.signal);
    }
    data = extractMedia(layout, opened.session, images);
  } finally {
    opened.session.dispose();
  }
  await releaseKeptWeakRefTargets();
  checkExportAbort(options.signal);
  const result = images
    ? translateMarkdownLayout(layout, await resolveMedia(data, options), images.syntax)
    : translateMarkdownLayout(layout);
  return withFontResolution(result, opened.session.fontResolution);
}
