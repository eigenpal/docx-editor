// Op kinds that can remove content without naming each removed node.
//
// Package reaps (notes, comments, header and footer parts) and op application (the section
// references a removed break hands on) gate on these kinds. A leaf module, so op application can
// read them without importing the store.

/** Revision ops whose result can remove a note reference along with the content it sits in. */
export const RESOLUTION_OPS: ReadonlySet<string> = new Set([
  'acceptRevision',
  'rejectRevision',
  'acceptAllRevisions',
  'rejectAllRevisions',
]);

/**
 * Ops that remove whole blocks without naming one, so no cheap subtree probe exists.
 *
 * Row and column deletion take a table id and carry away every cell paragraph under it —
 * comment range markers included. Replacing a story's blocks removes every paragraph, section
 * marks included. Gated by kind rather than by content: the reap they open is a before/after
 * diff and finds nothing when the removed content held no note, comment, or section mark.
 */
export const CONTENT_REMOVING_OPS: ReadonlySet<string> = new Set([
  'authorTable',
  'replaceStoryBlocks',
  'deleteTableRow',
  'deleteTableColumn',
  'mergeTableCells',
  'shiftTableCells',
  'removeContentControl',
  'removeRepeatingSectionItem',
  'removeToc',
]);
