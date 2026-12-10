/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/** Node-first DOCX-to-PDF conversion and reusable font-backed sessions. @packageDocumentation */
export { exportPdf, exportPdfFrom } from './export-pdf.ts';
export { openDocumentForExport } from './pdf-session.ts';
export { createPdfExportPool, exportPdfBatch } from './pool.ts';
export { PdfPoolError, PdfPoolQueueFullError } from './pool-options.ts';
export { warmUpPdfExport } from './pool-setup.ts';
export type {
  PdfBatchItem,
  PdfExportBatchOptions,
  PdfExportPool,
  PdfExportPoolCloseOptions,
  PdfExportPoolOptions,
  PdfExportPoolState,
  PdfExportPoolStats,
  PdfPoolBatchOptions,
  PdfPoolErrorReason,
  PdfPoolExportOptions,
} from './pool-options.ts';
export {
  PdfDocumentOpenError,
  PdfEncodingError,
  PdfFidelityError,
  PdfOutputLimitError,
  PdfPageLimitError,
} from './types.ts';
export { PdfWorkLimitError } from './context.ts';
export type {
  PdfDiagnostic,
  PdfExportOptions,
  PdfExportResult,
  PdfExportTimings,
  PdfFontOrigin,
  PdfFontsSource,
  PdfProjectionOptions,
  PdfExportSession,
  OpenPdfDocumentForExportOptions,
  OpenPdfDocumentForExportResult,
} from './types.ts';
export { createFontSource, customFonts, defineFontResolver } from '@docx-editor.dev/core/editor';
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
  ExportFontResolutionReport,
  ExportFontFaceResolution,
  ExportFontFamilyResolution,
  FontOriginFailure,
  ExportDroppedEmbeddedFont,
} from '@docx-editor.dev/core/export';
export type {
  FontShapingOptions,
  FontRequest,
  FontSourceSubstitution,
  FontSubstitution,
  FontSubstituteMatch,
  RevisionDisplayMode,
} from '@docx-editor.dev/core/layout';
export type { HeadlessDocumentRejection } from '@docx-editor.dev/core/store';
export { ExportResourceError } from '@docx-editor.dev/core/export';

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
export { REVISION_MARKUP_COLORS } from '@docx-editor.dev/core/editor';
