/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import type { ExportFontResolutionReport } from '@docx-editor.dev/core/export';
import type { Work } from './context.ts';
import { isScriptFallbackFace, reportsSubstitution } from '@docx-editor.dev/core/layout';
/** Report font-source recovery and substitutions that can change pagination. */
export function reportFontDiagnostics(resolution: ExportFontResolutionReport, work: Work): void {
  for (const failure of resolution.originFailures) {
    let detail = 'unknown error';
    try {
      detail = causeText(failure.cause) ?? detail;
    } catch {
      /* A diagnostic must not fail when a resolver throws an unsafe value. */
    }
    work.report('font-origin-failed', `A font source failed: ${detail}`, undefined, 'information', {
      originIndex: failure.originIndex,
      ...(failure.originName === undefined ? {} : { originName: failure.originName }),
    });
  }
  for (const family of resolution.families) {
    // A face of other widths: a generic stand-in, or a substitute that its source marks
    // `similar` or `coverage`. The editor's font notice uses the same rule.
    const stand = family.faces.find(
      (face) =>
        face.via === 'substitution' &&
        reportsSubstitution(family.family, face.sourceFamily, face.substitution?.match)
    );
    if (stand) {
      // The stand-in's metrics move line breaks and page count, so a strict export refuses
      // rather than paginate in another font. A script or symbol fallback face (the CJK or
      // mathematics face) is reported as information: no text face could do better. This also
      // says why the family's coverage is incomplete, so nothing else repeats it.
      work.report(
        'font-substitution',
        `${family.family} is not available; best-effort export renders it in ${stand.sourceFamily}`,
        undefined,
        isScriptFallbackFace(stand.sourceFamily) ? 'information' : 'unsupported'
      );
      continue;
    }
    if (
      family.coverage !== 'complete' ||
      family.faces.some(
        (face) =>
          face.via === 'substitution' &&
          face.sourceFamily.toLowerCase() === family.family.toLowerCase()
      )
    )
      work.report(
        'incomplete-font',
        family.coverage !== 'complete'
          ? `Font face coverage is incomplete for ${family.family}; inspect fontResolution`
          : `Font variants use substitute faces from ${family.family}; inspect fontResolution`,
        undefined,
        'information'
      );
  }
}

/**
 * The text of a font source failure: an error's message, or the fields of a failed face
 * (`FontLoadFailure`: family, URL, reason, and diagnostic). Only string fields are read, and
 * the text is capped, because a resolver can hand over any value.
 */
function causeText(cause: unknown): string | undefined {
  if (cause instanceof Error && typeof cause.message === 'string' && cause.message !== '')
    return cause.message.slice(0, 1024);
  if (!cause || typeof cause !== 'object') return undefined;
  const fields = cause as {
    readonly reason?: unknown;
    readonly diagnostic?: unknown;
    readonly url?: unknown;
    readonly request?: { readonly family?: unknown };
  };
  const text = (value: unknown): string | undefined =>
    typeof value === 'string' && value !== '' ? value.slice(0, 256) : undefined;
  const reason = text(fields.reason);
  if (!reason) return undefined;
  const family = text(fields.request?.family);
  const url = text(fields.url);
  const diagnostic = text(fields.diagnostic);
  return [
    [family, url && `(${url})`].filter(Boolean).join(' '),
    [reason, diagnostic].filter(Boolean).join(': '),
  ]
    .filter(Boolean)
    .join(': ');
}
