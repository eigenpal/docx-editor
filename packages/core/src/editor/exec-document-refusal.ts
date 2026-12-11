// The `exec()` result for a write that the document refused (editor seam).
//
// A command can pass the gate and still meet a refusal at the write: the store refuses the
// transaction, or the surface lane refuses the position. The lane publishes its reason on the
// surface. `exec()` returns that reason with a code that tells a refusal from a wrong call:
//
// - `locked`: protected content, such as a content control lock (`w:lock`, CT_Lock, ECMA-376
//   Part 1 §17.5.2.23), a data binding (`w:dataBinding`, CT_DataBinding, §17.5.2.6), or
//   document protection (`w:documentProtection`, CT_DocProtect, §17.15.1.29).
// - `unsupported`: the document cannot take this write here, or a collaboration session is
//   not ready.
// - `invalidArgs` and `notFound`: the caller must fix the call, such as a missing author, a
//   caret that is no longer in the document, or text typed into a generated table of contents.
//
// The refusal notice (`editor-refusal-notices.ts`) announces `locked` and `unsupported`, and
// leaves `invalidArgs` and `notFound` to the caller that reads the result.

import type { ExecErrorCode, ExecResult } from '../contracts/types.ts';
import { isCollaborationFailureCode } from '../collaboration/index.ts';
import { diagnosticCodeOfRefusal } from './diagnostic-codes.ts';
import { isMissingAuthorRefusal } from './docx-editor-author.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import { STALE_CARET_REFUSAL } from './surface-committed-caret.ts';
import { FIELD_CODE_INPUT_REFUSAL } from './surface-field-code-input.ts';
import { TOC_READ_ONLY_REFUSAL } from './surface-toc-ranges.ts';

export type DocumentRefusal = Exclude<ExecResult, { ok: true }>;

/**
 * The result for a refusal that the document published, as `reason`.
 *
 * `otherwise` is the code for a reason that names no lock, no caller fix, and no session
 * state. A command whose lane also publishes caller mistakes keeps `invalidArgs` for them.
 *
 * `callerFixes` says whether the reader's view refusals are the caller's to fix: field-code
 * view and a caret that left the document. The contract gives `insertText` and the structural
 * commands `invalidArgs` and `notFound` for them. A cut, paste, or delete from the chrome
 * passes `false`: the reader fixes these, so the result is `unsupported` and the refusal
 * notice says why. The generated table of contents is `invalidArgs` for every edit, as its
 * gate (`toc-command-refusal.ts`) refuses it before the write.
 */
export function documentRefusal(
  reason: string,
  otherwise: ExecErrorCode = 'unsupported',
  callerFixes = true
): DocumentRefusal {
  // A session that is not ready is a retry, as the contract documents.
  if (isCollaborationFailureCode(reason)) return { ok: false, code: 'unsupported', reason };
  if (isMissingAuthorRefusal(reason)) return { ok: false, code: 'invalidArgs', reason };
  const diagnostic = diagnosticCodeOfRefusal(reason);
  if (diagnostic === 'edit.protected-content' || diagnostic === 'edit.read-only') {
    return { ok: false, code: 'locked', reason };
  }
  if (reason === TOC_READ_ONLY_REFUSAL) return { ok: false, code: 'invalidArgs', reason };
  if (reason === FIELD_CODE_INPUT_REFUSAL) {
    return { ok: false, code: callerFixes ? 'invalidArgs' : 'unsupported', reason };
  }
  if (reason === STALE_CARET_REFUSAL || diagnostic === 'edit.stale-target') {
    return { ok: false, code: callerFixes ? 'notFound' : 'unsupported', reason };
  }
  return { ok: false, code: otherwise, reason };
}

/**
 * The refusal that one write published after `before` refusals, classified as
 * {@link documentRefusal} does with `otherwise`. When the write published none, the result is
 * the lane's own `fallback` sentence with the `unpublished` code: nothing names a refusal of
 * the document, so the notice stays quiet. Read by count, never from `lastRejection`: an
 * earlier command's reason stays there, and it is not the reason for this one.
 */
export function writeRefusal(
  mounted: Pick<PaginatedSurface, 'refusalSince'>,
  before: number,
  fallback: string,
  otherwise: ExecErrorCode = 'unsupported',
  unpublished: ExecErrorCode = 'invalidArgs'
): DocumentRefusal {
  const published = mounted.refusalSince(before);
  return published === null
    ? { ok: false, code: unpublished, reason: fallback }
    : documentRefusal(published, otherwise);
}
