// Faces that a font source declared but did not supply, collected per document load.
//
// A source can declare a family at 400 and 700 and then fail to load the 400 file. That face
// is missing, so it falls back like any missing face: it never stands in through the 700 face
// (`unavailableFontFaces` in `served-font-families.ts`). The load collects each such face here:
// a per-face failure in the answer, a source over the byte budget, and a source that admission
// refuses. Each face failure reaches the host's font callback once per load.

import type {
  EditorFontError,
  FontFaceRequest,
  FontSource,
} from '@docx-editor.dev/core/contracts/editor';
import {
  FontResolutionError,
  HARD_MAX_FONT_SOURCES,
  fontRequestKey,
  type FontResourceSnapshot,
} from '@docx-editor.dev/core/layout';
import { faceFailureError, failedFaceOf, toEditorFontError } from './font-configuration.ts';

/**
 * The faces that `answer` reports as failed. With `report`, each one also reaches the host's
 * font callback: pass it only when no origin composition reported them already.
 */
export function failedFontFaces(
  answer: unknown,
  report?: (error: EditorFontError) => void
): FontFaceRequest[] {
  const failures =
    typeof answer === 'object' && answer !== null
      ? (answer as { readonly failures?: unknown }).failures
      : undefined;
  if (!Array.isArray(failures)) return [];
  const faces: FontFaceRequest[] = [];
  const count = Math.min(failures.length, HARD_MAX_FONT_SOURCES);
  for (let index = 0; index < count; index += 1) {
    const failure: unknown = failures[index];
    const request = failedFaceOf(failure);
    if (!request) continue;
    faces.push(request);
    if (report) report(faceFailureError(failure, request));
  }
  return faces;
}

/**
 * The composed sources that `snapshot` refuses, by `fontRequestKey`. Each refusal reaches
 * `report`, and its face joins `failed`: no other face of the family stands in for it.
 */
export function refusedFontRequests(
  snapshot: Pick<FontResourceSnapshot, 'resolve'>,
  sources: readonly FontSource[],
  report: (error: EditorFontError) => void,
  failed: FontFaceRequest[]
): Set<string> {
  const refused = new Set<string>();
  for (const source of sources) {
    const resolved = snapshot.resolve(source.request);
    if (resolved instanceof FontResolutionError) {
      report(toEditorFontError(resolved));
      refused.add(fontRequestKey(source.request));
      failed.push(source.request);
    }
  }
  return refused;
}
