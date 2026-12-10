/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import {
  fontFailureText,
  fontSubstitutionNotice,
  type ExportFontResolutionReport,
} from '@docx-editor.dev/core/export';
import type { Work } from './context.ts';
/** Report font-source recovery and substitutions that can change pagination. */
export function reportFontDiagnostics(resolution: ExportFontResolutionReport, work: Work): void {
  for (const failure of resolution.originFailures)
    work.report(
      'font-origin-failed',
      `A font source failed: ${fontFailureText(failure.cause)}`,
      undefined,
      'information',
      {
        originIndex: failure.originIndex,
        ...(failure.originName === undefined ? {} : { originName: failure.originName }),
      }
    );
  for (const family of resolution.families) {
    // A face of other widths: a generic stand-in, or a substitute that its source marks
    // `similar` or `coverage`. The editor's font notice and Markdown conversion use the same
    // rule. Its metrics move line breaks and page count, so `fidelityPolicy: 'strict'` refuses
    // it (`export-pdf.ts` refuses each diagnostic that is not `information`). A script or
    // symbol fallback face (CJK, mathematics, symbol, Arabic, or emoji) is `information`: no
    // text face could do better. The notice also says why the family's coverage is
    // incomplete, so nothing else repeats it.
    const notice = fontSubstitutionNotice(family);
    if (notice) {
      work.report(
        'font-substitution',
        notice.message,
        undefined,
        notice.scriptFallback ? 'information' : 'unsupported'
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
