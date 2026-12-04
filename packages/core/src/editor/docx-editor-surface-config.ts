// The `DocxEditorConfig` fields the surface takes as they are, and the editor's field scope, kept
// out of the composition root so `docx-editor.ts` stays under the max-lines gate.

import type { DocxEditorConfig } from './docx-editor-types.ts';
import type { PaginatedSurfaceRuntimeOptions } from './surface-runtime-options.ts';
import { createEditorPictureCache, type EditorPictureCache } from './editor-picture-cache.ts';
import { copyValidFieldDate } from '../layout/field-date.ts';
import { surfaceFieldResultsScope, type SurfaceFieldResultsScope } from './field-results-scope.ts';

/**
 * Each editor's pictures, kept across its loads. Keyed by the editor's config object, which
 * the editor holds for its lifetime. Two editors built from one config object share it, which
 * is safe: entries are keyed by picture content and counted by the surfaces that use them.
 */
const pictureCaches = new WeakMap<DocxEditorConfig, EditorPictureCache>();

/** The pass-through surface options of `config`, each present only when the host set it. */
export function configSurfaceOptions(
  config: DocxEditorConfig
): Pick<
  PaginatedSurfaceRuntimeOptions,
  'tableInteractionLabel' | 'imageDecodePort' | 'lockedControlNavigation' | 'fieldDate'
> &
  Required<Pick<PaginatedSurfaceRuntimeOptions, 'pictureCache'>> {
  let pictureCache = pictureCaches.get(config);
  if (!pictureCache) pictureCaches.set(config, (pictureCache = createEditorPictureCache()));
  return {
    pictureCache,
    ...(config.tableInteractionLabel
      ? { tableInteractionLabel: config.tableInteractionLabel }
      : {}),
    ...(config.imageDecodePort ? { imageDecodePort: config.imageDecodePort } : {}),
    ...(config.lockedControlNavigation === 'atomic' ? { lockedControlNavigation: 'atomic' } : {}),
    ...(config.fieldDate ? { fieldDate: copyValidFieldDate(config.fieldDate)! } : {}),
  };
}

/**
 * The editor's field scope: its field-result mode and its validated copy of `fieldDate`. Refused,
 * not approximated: `editable` with a collaboration session throws, because a shared session
 * keeps every field one unit.
 */
export function editorFieldScope(
  config: DocxEditorConfig,
  collaborationModel: unknown
): SurfaceFieldResultsScope {
  return surfaceFieldResultsScope({
    fieldResults: config.fieldResults,
    collaborationModel,
    fieldDate: config.fieldDate,
  });
}
