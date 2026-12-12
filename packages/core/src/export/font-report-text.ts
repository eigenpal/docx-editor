// The words every exporter uses for font problems, so PDF and Markdown conversion report the
// same failure and the same substitute in the same text.

import { isScriptFallbackFace, reportsSubstitution } from '../layout/font-fallback-rules.ts';
import type { ExportFontFamilyResolution } from './document-export-font-resolution.ts';

/**
 * The text of a font source failure (`ExportFontResolutionReport.originFailures[].cause`):
 * an error's message, or the family, URL, reason, and diagnostic of a failed face. Only string
 * fields are read and the text is capped, because a resolver can hand over any value. Never
 * throws.
 *
 * @example
 * ```ts
 * for (const failure of report.originFailures) console.warn(fontFailureText(failure.cause));
 * // Brand Sans (file:///fonts/Brand.ttf): networkError: fetch failed
 * ```
 * @public
 */
export function fontFailureText(cause: unknown): string {
  try {
    return causeText(cause) ?? 'unknown error';
  } catch {
    // A getter on an untrusted value can throw; the report must not.
    return 'unknown error';
  }
}

/**
 * The display text for a family whose regular, bold, italic, or bold-italic faces do not all
 * resolve (`coverage` is not `'complete'`), or `undefined`.
 * @public
 */
export function fontCoverageMessage(family: ExportFontFamilyResolution): string | undefined {
  return family.coverage === 'complete'
    ? undefined
    : `Font face coverage is incomplete for ${family.family}; line and page breaks can differ`;
}

/** A family that an export draws in a face of other widths. @public */
export interface ExportFontSubstitutionNotice {
  /** The family that the document names. */
  readonly family: string;
  /** The family that draws it. */
  readonly sourceFamily: string;
  /**
   * The substitute is a script or symbol fallback face (CJK, mathematics, symbol, Arabic, or
   * emoji). No text face could do better without the original font, so a strict export
   * accepts it.
   */
  readonly scriptFallback: boolean;
  /** Display text. */
  readonly message: string;
}

/**
 * The substitute that an export reports for `family`, or `undefined`: a face of other widths,
 * whose lines can break at other places than in the original font. It uses the same rule as
 * the editor's font notice (`reportsSubstitution`).
 * @public
 */
export function fontSubstitutionNotice(
  family: ExportFontFamilyResolution
): ExportFontSubstitutionNotice | undefined {
  const face = family.faces.find(
    (candidate) =>
      candidate.via === 'substitution' &&
      reportsSubstitution(family.family, candidate.sourceFamily, candidate.substitution?.match)
  );
  if (!face) return undefined;
  return Object.freeze({
    family: family.family,
    sourceFamily: face.sourceFamily,
    scriptFallback: isScriptFallbackFace(face.sourceFamily),
    message: `${family.family} is drawn in ${face.sourceFamily}, a face with other widths; line and page breaks can differ`,
  });
}

function causeText(cause: unknown): string | undefined {
  if (cause instanceof Error && typeof cause.message === 'string' && cause.message !== '')
    return cause.message.slice(0, 1024);
  if (!cause || typeof cause !== 'object') return undefined;
  // A failed face (`FontLoadFailure`: request, url, reason) or a failed packaged file of
  // `@docx-editor.dev/fonts` (family, file, code).
  const fields = cause as {
    readonly reason?: unknown;
    readonly code?: unknown;
    readonly diagnostic?: unknown;
    readonly url?: unknown;
    readonly file?: unknown;
    readonly family?: unknown;
    readonly request?: { readonly family?: unknown };
  };
  const text = (value: unknown): string | undefined =>
    typeof value === 'string' && value !== '' ? value.slice(0, 256) : undefined;
  const reason = text(fields.reason) ?? text(fields.code);
  if (!reason) return undefined;
  const family = text(fields.request?.family) ?? text(fields.family);
  const url = text(fields.url) ?? text(fields.file);
  const diagnostic = text(fields.diagnostic);
  return [
    [family, url && `(${url})`].filter(Boolean).join(' '),
    [reason, diagnostic].filter(Boolean).join(': '),
  ]
    .filter(Boolean)
    .join(': ');
}
