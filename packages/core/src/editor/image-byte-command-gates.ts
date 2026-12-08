// The gates of the byte commands that `executeImageCommand` runs: which of them join a history
// group, and which pictures suggesting mode can replace as a tracked swap (issue 2249).

import type {
  CanResult,
  EditorCommand,
  ExecResult,
  HistoryGroupOptions,
} from '../contracts/editor.ts';
import { drawingPastePoint } from './drawing-paste-target.ts';
import type { ImageByteCommand } from '../contracts/embedded-object.ts';
import {
  contentControlRefusal,
  trackedPictureTarget,
  trackedSwapRefusal,
} from '../store/store/tree-package-embedded-objects.ts';
import type { ImageIntentResult } from '../store/store/tree-package-images.ts';
import type { OoxmlPart } from '../store/package/ooxml-tree.ts';
import { MODE_CHANGED_REASON } from './surface-embedded-object-ops.ts';
import { LOCKED_FORMAT_REASON } from './content-lock-format-refusal.ts';
import type { EditorHistoryGroups } from './editor-history-groups.ts';
import { TRACKED_PICTURE_REPLACE_REASON } from './opening-editing-mode.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import { partOfNodeId } from './surface-scope.ts';
import {
  COMPOSING_REASON,
  INSERT_BOUND_REASON,
  INVALID_PICTURE_REASON,
  MOVE_DESTINATION_REASON,
  PICTURE_CONTROL_REASON,
  STALE_INSERT_TARGET_REASON,
} from './editor-point-target.ts';
import { parentNodeOf } from '../store/package/ooxml-edit.ts';
import { MAX_SWAP_PARAGRAPH_OBJECTS } from '../store/store/tracked-swap-scope.ts';

/** Why `command` cannot take `options.historyGroup`: only an object replacement joins a group. */
export function imageGroupRefusal(
  command: ImageByteCommand,
  options: HistoryGroupOptions | undefined,
  groups: EditorHistoryGroups | undefined
): Extract<ExecResult, { ok: false }> | null {
  if (options?.historyGroup === undefined) return null;
  if (command.type !== 'replaceEmbeddedObject')
    return {
      ok: false,
      code: 'unsupported',
      reason: `${command.type} does not support history grouping`,
    };
  return groups?.validate(options) ?? null;
}

/**
 * Why `replaceImage` cannot replace the picture `drawingNodeId`: a content control that locks
 * its content, or, when `tracked`, no tracked swap (`w:del` and `w:ins`, ECMA-376 Part 1,
 * 17.13.5.14 and 17.13.5.18) for it. Null when it can.
 */
export function pictureReplaceRefusal(
  surface: PaginatedSurface,
  drawingNodeId: string,
  tracked: boolean
): CanResult | null {
  const part = partOfNodeId(surface.session, drawingNodeId);
  const control = part ? contentControlRefusal(part, drawingNodeId, tracked) : null;
  if (control === 'locked') return { ok: false, code: 'locked', reason: LOCKED_FORMAT_REASON };
  if (control === 'bound') return { ok: false, code: 'bound', reason: INSERT_BOUND_REASON };
  if (!tracked) return null;
  if (control === 'picture-control') return storeRefusal(control);
  if (!part) return storeRefusal('picture-not-replaceable');
  if (inMoveDestination(part, drawingNodeId))
    return { ok: false, code: 'unsupported', reason: MOVE_DESTINATION_REASON };
  // The dry run applies the swap's own ops, so it refuses exactly what the write would.
  const swap = trackedSwapRefusal(part, drawingNodeId, surface.author() ?? '');
  if (swap === 'field-result-unsupported') return storeRefusal(swap);
  if (!trackedPictureTarget(part, drawingNodeId, ''))
    return storeRefusal('picture-not-replaceable');
  return swap ? storeRefusal(swap) : null;
}

/** Whether `nodeId` lies in a tracked move destination (`w:moveTo`, 17.13.5.25) of its paragraph. */
function inMoveDestination(part: OoxmlPart, nodeId: string): boolean {
  for (let at = parentNodeOf(part, nodeId); at && at.kind !== 'paragraph';) {
    if (at.kind === 'revisionMoveTo') return true;
    at = parentNodeOf(part, at.id);
  }
  return false;
}

type Refusal = Extract<ExecResult, { ok: false }>;
const refusal = (code: Refusal['code'], reason: string): Refusal =>
  Object.freeze({ ok: false, code, reason });

/** The reason when the document moved between the dry run and the write. */
export { MODE_CHANGED_REASON };
export const REPLACE_STALE_REASON = 'the document changed; read the target again';
/** The reason for a tracked replacement inside a field result (`w:fldChar`, Part 1, 17.16.18). */
export const FIELD_RESULT_REASON =
  'suggesting mode cannot propose a replacement inside a field result';
/**
 * The reason for a tracked replacement that has no valid place in the text. Its diagnostic
 * code is `edit.tracked-image-replace-unsupported`.
 */
export const REPLACE_POSITION_REASON =
  'suggesting mode cannot propose the replacement at this position';
/** The reason for an in-place object replacement that the store refused for another cause. */
export const REPLACE_REFUSED_REASON = 'the replacement was refused';

/**
 * The reason for a tracked replacement in a paragraph that holds more pictures and objects than
 * a tracked swap checks (`MAX_SWAP_PARAGRAPH_OBJECTS`).
 */
export const CROWDED_PARAGRAPH_REASON = `suggesting mode cannot propose a replacement in a paragraph this large, with more than ${MAX_SWAP_PARAGRAPH_OBJECTS} pictures and objects or too much content; replace it in editing mode`;

export { INSERT_BOUND_REASON };

/**
 * The stable result of each refusal detail that a tracked picture replacement or an object
 * replacement can report from the store. A detail that is not listed reports
 * `REPLACE_POSITION_REASON` when tracked and `REPLACE_REFUSED_REASON` otherwise, never the raw
 * store token, so hosts can rely on the code and the reason. Exported for the translation test.
 */
export const STORE_REFUSALS: Readonly<Record<string, Refusal>> = {
  'tracked-swap-crowded': refusal('unsupported', CROWDED_PARAGRAPH_REASON),
  bound: refusal('bound', INSERT_BOUND_REASON),
  locked: refusal('locked', LOCKED_FORMAT_REASON),
  'the document is open for viewing': refusal('locked', 'the document is open for viewing'),
  'ime-composition-active': refusal('locked', COMPOSING_REASON),
  'picture-not-replaceable': refusal('unsupported', TRACKED_PICTURE_REPLACE_REASON),
  'picture-control': refusal('unsupported', PICTURE_CONTROL_REASON),
  'field-result-unsupported': refusal('unsupported', FIELD_RESULT_REASON),
  'invalid-image': refusal('invalidArgs', INVALID_PICTURE_REASON),
  'stale-package-epoch': refusal('notFound', 'stale package revision'),
  'stale drawing selection': refusal('notFound', 'stale drawing selection'),
  'editing-mode-changed': refusal('notFound', MODE_CHANGED_REASON),
  'unknown-part': refusal('notFound', REPLACE_STALE_REASON),
  'unknown-paragraph': refusal('notFound', REPLACE_STALE_REASON),
  'unknown-node': refusal('notFound', REPLACE_STALE_REASON),
  'tracked changes need a non-empty author': refusal(
    'invalidArgs',
    'tracked changes need a non-empty author'
  ),
};

/** The stable result of a store refusal `detail`, with `known` taking precedence. */
export function storeRefusal(
  detail: string | undefined,
  known: Readonly<Record<string, Refusal>> = {},
  tracked = true
): Refusal {
  const key = detail ?? '';
  // Own keys only: a store detail such as `constructor` must not read the tables' prototype.
  if (Object.hasOwn(known, key)) return known[key]!;
  if (Object.hasOwn(STORE_REFUSALS, key)) return STORE_REFUSALS[key]!;
  return refusal('unsupported', tracked ? REPLACE_POSITION_REASON : REPLACE_REFUSED_REASON);
}

/**
 * The `replaceImage` result of a refused picture write. A tracked swap reports stable codes. An
 * in-place write keeps the `invalidArgs` result with the store detail that it always reported.
 */
const IN_PLACE_REFUSALS = new Set(['invalid-image', 'locked', 'bound', 'ime-composition-active']);

export function replaceFailure(
  result: Extract<ImageIntentResult, { ok: false }>,
  tracked: boolean
): ExecResult {
  if (tracked) return storeRefusal(result.detail ?? result.reason);
  // A document that changed reports `notFound`, as every image and object command does.
  if (result.detail === 'stale-package-epoch')
    return { ok: false, code: 'notFound', reason: 'stale package revision' };
  // The refusals a person can meet, such as bytes that do not decode, keep a translated reason.
  const detail = result.detail ?? '';
  if (IN_PLACE_REFUSALS.has(detail)) return STORE_REFUSALS[detail]!;
  return {
    ok: false,
    code: 'invalidArgs',
    reason: result.detail ?? result.reason ?? 'replaceImage was refused',
  };
}

/**
 * Where `insertImage` puts the picture: the command's point, else before a selected drawing's
 * anchor run, as every paste lane does, else the caret. A host selection write at a drawing's
 * start or right after it selects that drawing, so content goes in before it.
 */
export function pictureInsertPoint(
  surface: PaginatedSurface,
  command: Extract<EditorCommand, { type: 'insertImage' }>
): { readonly paragraphId: string; readonly offset: number } {
  return command.at ?? drawingPastePoint(surface) ?? surface.state().selection.anchor;
}

/** The reason for an insert that the content at its point cannot take. */
export const INSERT_POSITION_REASON =
  'a picture cannot go here; move the caret away from the field or note reference';
/** A picture insert inside the text of a table cell, which the store keeps in one run. */
export const INSERT_TABLE_REASON =
  'a picture cannot be inserted inside text in a table cell; move the caret to the start or end of the cell text';
/**
 * A picture over a range that reaches placeholder text (`w:showingPlcHdr`, ECMA-376 Part 1,
 * 17.5.2.39). Typed text takes the placeholder's place; a picture cannot yet, so it is refused.
 */
export const INSERT_PROMPT_REASON =
  'a picture cannot replace placeholder text; select text outside the content control, or type into it first';
/** The reason for an insert into a field result (`w:fldChar`, ECMA-376 Part 1, 17.16.18). */
export const INSERT_FIELD_RESULT_REASON =
  'a picture cannot be inserted inside a field result; place the caret outside the field';

/**
 * A tracked picture insert inside a link or content control of another author's pending
 * insertion (`w:ins`, 17.13.5.18), which the store cannot split into two suggestions.
 */
export const INSERT_FOREIGN_REASON =
  "a picture cannot go inside another author's suggestion here; move the caret out of the link or content control";
/** Any other refused picture insert: a sentence, never a raw store token. */
export const INSERT_REFUSED_REASON = 'a picture cannot be inserted here; move the caret';

/** The store details that a picture insert reports with a reason of its own. */
const INSERT_REFUSALS: Readonly<Record<string, Refusal>> = {
  'the document is open for viewing': refusal('locked', 'the document is open for viewing'),
  locked: refusal('locked', LOCKED_FORMAT_REASON),
  'drawing-locked': refusal('locked', LOCKED_FORMAT_REASON),
  'ime-composition-active': refusal('locked', COMPOSING_REASON),
  'stale-package-epoch': refusal('notFound', 'stale package revision'),
  'tracked changes need a non-empty author': refusal(
    'invalidArgs',
    'tracked changes need a non-empty author'
  ),
  'invalid-image': refusal('invalidArgs', INVALID_PICTURE_REASON),
  'invalid-dimensions': refusal('invalidArgs', 'insertImage dimensions must be positive'),
  'field-result-unsupported': refusal('invalidArgs', INSERT_FIELD_RESULT_REASON),
  // The point is at a field's start or inside an atom, or the replaced drawing is not there.
  'invalid-range': refusal('invalidArgs', INSERT_POSITION_REASON),
  'cross-cell-drawing': refusal('invalidArgs', INSERT_TABLE_REASON),
  'replaces-prompt': refusal('unsupported', INSERT_PROMPT_REASON),
  // A host selection between the two halves of a surrogate pair.
  'splits-surrogate-pair': refusal('invalidArgs', INSERT_POSITION_REASON),
  'replaced-drawing-not-at-insert-point': refusal('invalidArgs', INSERT_POSITION_REASON),
};
/**
 * Store details of a target that is gone: the document changed, or the point no longer fits
 * its paragraph, or the drawing it replaces is no longer a picture.
 */
const STALE_INSERT_DETAILS = new Set([
  'unknown-paragraph',
  'not-a-paragraph',
  'unknown-part',
  'unknown-node',
  'offset-out-of-range',
  'not-a-picture-drawing',
]);

/**
 * The result of a refused picture insert, from the dry run or the write, so the two agree. A
 * lock reports `locked`, as a replacement does; a data binding reports `bound`; a target that
 * is gone reports `notFound`. Each of these, and each detail in the table, has a sentence that
 * the toolbar translates. A point inside another author's suggestion reports `unsupported`, and
 * any other store detail reports `invalidArgs` with a generic sentence, never the store token.
 */
export function insertRefusal(detail: string | undefined): Refusal {
  const key = detail ?? '';
  const known = Object.hasOwn(INSERT_REFUSALS, key) ? INSERT_REFUSALS[key] : undefined;
  if (known) return known;
  if (key === 'bound') return refusal('bound', INSERT_BOUND_REASON);
  if (STALE_INSERT_DETAILS.has(key)) return refusal('notFound', STALE_INSERT_TARGET_REASON);
  if (key.startsWith('unsupported-revision:')) return refusal('unsupported', INSERT_FOREIGN_REASON);
  return refusal('invalidArgs', INSERT_REFUSED_REASON);
}
