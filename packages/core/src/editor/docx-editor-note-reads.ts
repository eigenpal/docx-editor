// The facade's note reads, split from `docx-editor.ts`: the properties of the caret section,
// the hover preview, and the displayed mark of one note. Each read returns its empty value
// while no surface is mounted.

import type { Editor } from '../contracts/editor.ts';
import type { PaginatedSurface } from './paginated-surface.ts';

type NoteFacadeMembers = Pick<
  Editor,
  'getNotePropertiesState' | 'getNotePreviewText' | 'getNoteDisplayMark'
>;

export function noteFacadeMembers(surface: () => PaginatedSurface | null): NoteFacadeMembers {
  return {
    getNotePropertiesState: () => surface()?.notePropertiesState?.() ?? null,
    getNotePreviewText: (scopeId) => surface()?.notePreviewText?.(scopeId) ?? null,
    getNoteDisplayMark: (scopeId) => surface()?.noteDisplayMark?.(scopeId) ?? null,
  };
}
