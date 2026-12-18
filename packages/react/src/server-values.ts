// React Server Components can read these values without initializing hooks or
// contexts. Keep this internal build entry free of React runtime imports.
import { REVIEW_MARKERS_GUTTER_PX } from '@docx-editor.dev/core/editor';

export { VERSION } from './version';
export { DEFAULT_WATERMARK_PRESETS } from './editor/watermark-dialog-model';
export * from './editor/navigation/navigation-geometry';
export { normalizeImageBytes, prepareImageBytes } from './editor/images/normalizeImageFile';

/** Chrome slots for the content-control group (design S14). @public */
export const CONTENT_CONTROL_SLOTS = {
  showAll: 'contentControl.showAll',
  formFill: 'contentControl.formFill',
  inspector: 'contentControl.inspector',
  remove: 'contentControl.remove',
} as const;

/** @public */
export type ContentControlSlotId =
  (typeof CONTENT_CONTROL_SLOTS)[keyof typeof CONTENT_CONTROL_SLOTS];

// Keep these pixel dimensions independent of component initialization.
export const OUTLINE_LEFT_OFFSET = 12;
export const OUTLINE_WIDTH = 240;
const OUTLINE_PAGE_GAP = 16;
// Matches PagedEditor's VIEWPORT_PADDING_TOP so the panel header lines up
// with the page's top edge.
export const OUTLINE_TOP_PADDING = 24;
export const OUTLINE_RESERVED_SPACE = OUTLINE_LEFT_OFFSET + OUTLINE_WIDTH + OUTLINE_PAGE_GAP;

// Reserve the button and a gap when the outline is collapsed.
export const OUTLINE_BUTTON_LEFT_OFFSET = 12;
const OUTLINE_BUTTON_BOX = 36;
export const OUTLINE_BUTTON_RESERVED_SPACE =
  OUTLINE_BUTTON_LEFT_OFFSET + OUTLINE_BUTTON_BOX + OUTLINE_PAGE_GAP;

// Exported so the outline toggle/panel can inset past the vertical ruler
// (it overlays the editor's inline-start edge) instead of rendering on top of it.
export const RULER_WIDTH = 20;

/** Full reservation: the 300px card column plus its 16px gutter off the page edge. */
export const REVIEW_PANE_GUTTER = 316;

/** The marker strip: anchors and the add-comment button, no cards. */
export const REVIEW_MARKERS_GUTTER = REVIEW_MARKERS_GUTTER_PX;
