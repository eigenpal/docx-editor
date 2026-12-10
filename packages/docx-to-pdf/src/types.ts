/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type {
  ExportFontResolutionReport,
  FontBackedExportCapabilities,
  OpenFontBackedDocumentForExportResult,
  OpenFontBackedDocumentForExportOptions,
} from '@docx-editor.dev/core/export';
import type { FontOrigin, FontShapingOptions } from '@docx-editor.dev/core/editor';
import {
  describeDocumentRejection,
  type HeadlessDocumentRejection,
} from '@docx-editor.dev/core/store';
import type { ReviewDisplayMode } from '@docx-editor.dev/core/editor';

/** A bounded explanation of content the PDF cannot reproduce. @public */
export interface PdfDiagnostic {
  /** Machine-readable diagnostic identifier. Handle unknown codes by severity. */
  readonly code: string;
  /** Human-readable explanation. Do not use this text for program control. */
  readonly message: string;
  /** Zero-based page index. Omitted for document-wide diagnostics. */
  readonly pageIndex?: number;
  /** One-based page number for display, consistent with Markdown warnings. */
  readonly pageNumber?: number;
  /** Failed font source index, when this diagnostic describes a source failure. */
  readonly originIndex?: number;
  /** Failed font source name, when the source provided one. */
  readonly originName?: string;
  /** Strict export permits only information diagnostics. */
  readonly severity: 'unsupported' | 'approximation' | 'information';
}
/** A font configuration or document-aware resolver. @public */
export type PdfFontOrigin = FontOrigin;
/** Ordered font configurations or resolvers. Earlier sources take priority. @public */
export type PdfFontsSource = PdfFontOrigin | readonly PdfFontOrigin[];
/** Node conversion controls. Font substitution follows Core's independent fontPolicy. @public */
export interface PdfExportOptions extends Omit<
  OpenFontBackedDocumentForExportOptions,
  'fonts' | 'measurer' | 'producer' | 'reuseAcrossRevisions' | 'fontShaping'
> {
  /**
   * Text shaping limits. The per-face byte ceiling defaults to 40 MiB, so installed CJK
   * collections such as SimSun are not replaced. The hard maximum is 64 MiB.
   */
  readonly fontShaping?: FontShapingOptions;
  /** Revision display mode. Defaults to all-markup, which shows insertions and deletions. */
  readonly displayMode?: ReviewDisplayMode;
  /** Apply optional document ligatures during measurement and output. Defaults to true. */
  readonly documentLigatures?: boolean;
  /** Sources after embedded fonts and before the built-in generic substitutes. */
  readonly lastResortFonts?: PdfFontsSource;
  /**
   * Use fonts installed on the system before packaged substitutes. Any family that the
   * document names can resolve to an installed font, so output depends on the machine's fonts.
   * Set to false for the same output on every machine. Defaults to true.
   */
  readonly useSystemFonts?: boolean;
  /** Font sources before installed and packaged fonts. */
  readonly fonts?: PdfFontsSource;
  /** Font sources after packaged fonts and before embedded fonts. */
  readonly fallbackFonts?: PdfFontsSource;
  /**
   * `'best-effort'` (the default) returns the available output with `diagnostics`. `'strict'`
   * rejects unsupported or approximate content with a `PdfFidelityError`.
   *
   * @remarks Before version 2.45, the default was `'strict'`. To keep refusing unsupported
   * content, pass `fidelityPolicy: 'strict'`.
   */
  readonly fidelityPolicy?: 'strict' | 'best-effort';
  /** Include native PDF comment annotations. Defaults to true. */
  readonly comments?: boolean;
  /** Cooperative conversion deadline. Defaults to 60000 milliseconds. */
  readonly timeoutMs?: number;
  /** Maximum encoded bytes, from 1 to 67108864. Defaults to 67108864. */
  readonly maxOutputBytes?: number;
  /** Maximum output pages, from 1 to 10000. Checked after layout. Defaults to 10000. */
  readonly maxPages?: number;
}
/** Elapsed milliseconds for each conversion phase. @public */
export interface PdfExportTimings {
  readonly openMs: number;
  readonly layoutMs: number;
  readonly paintMs: number;
  readonly saveMs: number;
}
/** Result owns its bytes; mutating them does not affect a session or subsequent export. @public */
export interface PdfExportResult {
  /** Owned, mutable PDF bytes. Use application/pdf when serving them. */
  readonly bytes: Uint8Array;
  /** Physical PDF page count. */
  readonly pageCount: number;
  /** Layout revision for this conversion; not a persistent document identifier. */
  readonly layoutRevision: number;
  /** Revision display mode applied to the document. */
  readonly displayMode: ReviewDisplayMode;
  /** Selected faces, substitutions, and failed font sources. */
  readonly fontResolution: ExportFontResolutionReport;
  /** Immutable output limitations and informational notices. */
  readonly diagnostics: readonly PdfDiagnostic[];
  /** Wall-clock milliseconds spent opening and resolving fonts, laying out, painting, and saving. */
  readonly timings: PdfExportTimings;
}
/** Requested content could not be represented faithfully. @public */
export class PdfFidelityError extends Error {
  readonly code = 'fidelityUnsupported';
  constructor(readonly diagnostics: readonly PdfDiagnostic[]) {
    super(fidelityMessage(diagnostics));
    this.name = 'PdfFidelityError';
  }
}

/** The refusal message with the first unsupported or approximate content it names. */
function fidelityMessage(diagnostics: readonly PdfDiagnostic[]): string {
  const blocking = diagnostics.filter((item) => item.severity !== 'information');
  const first = blocking[0];
  const more = blocking.length > 1 ? ` (and ${blocking.length - 1} more)` : '';
  return (
    'PDF export cannot faithfully represent all requested content' +
    (first ? `: ${first.code}: ${first.message.replace(/\.$/, '')}${more}` : '') +
    ". Use fidelityPolicy 'best-effort' to export with diagnostics."
  );
}
/** Core refused the input package. @public */
export class PdfDocumentOpenError extends Error {
  readonly code = 'documentOpenFailed';
  constructor(
    readonly reason: HeadlessDocumentRejection | 'aborted',
    readonly detail?: string
  ) {
    super(
      `Cannot open DOCX: ${
        reason === 'aborted'
          ? `the caller aborted the conversion (aborted)${detail ? `: ${detail}` : ''}`
          : describeDocumentRejection(reason, detail)
      }`
    );
    this.name = 'PdfDocumentOpenError';
  }
}
/** PDF encoding failed after a document was opened. @public */
export class PdfEncodingError extends Error {
  readonly code: 'encodingFailed' | 'outputTooLarge' = 'encodingFailed';
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'PdfEncodingError';
  }
}

/** Encoded output exceeds the configured byte limit. @public */
export class PdfOutputLimitError extends PdfEncodingError {
  override readonly code = 'outputTooLarge';
  constructor(
    readonly limit: number,
    readonly actual: number
  ) {
    super(`PDF output exceeds the size limit: encoded ${actual} bytes; maxOutputBytes is ${limit}`);
    this.name = 'PdfOutputLimitError';
  }
}
/** Layout exceeds the configured page limit. @public */
export class PdfPageLimitError extends RangeError {
  readonly code = 'pageLimitExceeded';
  constructor(
    readonly limit: number,
    readonly actual: number
  ) {
    super(`PDF layout exceeds the page limit: laid out ${actual} pages; maxPages is ${limit}`);
    this.name = 'PdfPageLimitError';
  }
}

/** Output controls for a caller-owned PDF session. @public */
export type PdfProjectionOptions = Pick<
  PdfExportOptions,
  | 'comments'
  | 'fidelityPolicy'
  | 'timeoutMs'
  | 'maxOutputBytes'
  | 'maxPages'
  | 'signal'
  | 'displayMode'
>;
/** Font and layout controls for a reusable immutable-byte session. @public */
export type OpenPdfDocumentForExportOptions = Omit<
  PdfExportOptions,
  'comments' | 'fidelityPolicy' | 'timeoutMs' | 'maxOutputBytes' | 'maxPages'
>;
/** Session that retains the admitted fonts and glyph capabilities needed by PDF output. @public */
export type PdfExportSession = FontBackedExportCapabilities;
/** Open result with the same success/refusal shape as Markdown sessions. @public */
export type OpenPdfDocumentForExportResult = OpenFontBackedDocumentForExportResult;
