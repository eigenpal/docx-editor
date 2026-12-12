// Why the editor refuses edits at the selection, in one place: `snapshot().writeLock`.
//
// Each state already refuses commands one by one, with a reason on each refusal. Chrome that
// greys out every control then looks frozen, because no single control says why. This read
// names the first state that refuses an ordinary edit at the selection, from the widest state
// to the narrowest, so a host can show one status and the packaged chrome can show
// and announce it.

import type { EditorWriteLock, EditorWriteLockCode } from '../contracts/editor-write-lock.ts';
import type { DocumentEditingMode } from '../contracts/editor-review.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import { refreshGuardSet, refreshWriteBlocked, writeBlockReason } from './refresh-write-guard.ts';
import {
  DATA_BOUND_REASON,
  commandProtectionRefusal,
  contentLockPolicyFor,
} from './command-protection.ts';
import { tocCommandRefusal } from './toc-command-refusal.ts';
import { contentLockFormatRefusal } from './content-lock-format-refusal.ts';
import { partOfNodeId } from './surface-scope.ts';
import { isBoundAt } from '../store/store/tree-op-nodes.ts';
import { contentControlsIn } from '../store/package/content-control-nodes.ts';
import { paragraphOffsetIndex } from '../store/store/tree-op-segments.ts';
import { findNode } from '../store/package/ooxml-edit.ts';
import type { OoxmlPart } from '../store/package/ooxml-tree.ts';

/** Why a read-only host or document refuses every edit. */
export const READ_ONLY_WRITE_LOCK = 'the document is read-only';
/** Why the viewing mode refuses every edit. */
export const VIEWING_WRITE_LOCK = 'the document is open for viewing';

/** The edits the selection-level probes ask about: typing, and run formatting at the caret. */
const TYPING = { type: 'insertText', text: ' ' } as const;
const FORMATTING = { type: 'toggleMark', mark: 'bold' } as const;

/** What the derivation reads. `hostMode` is the host's `mode` option. */
export interface WriteLockInputs {
  readonly container: HTMLElement | null | undefined;
  readonly surface: PaginatedSurface | null;
  readonly hostMode: string | undefined;
  readonly editingMode: DocumentEditingMode;
}

/**
 * Whether the loaded document takes edits at all: a mounted, editable session that no host
 * mode, viewing mode, refresh, or preview holds. Selection-level locks do not count.
 */
export function editableNow(inputs: WriteLockInputs): boolean {
  const { container, surface } = inputs;
  return (
    surface !== null &&
    surface.session.editable &&
    inputs.hostMode !== 'view' &&
    inputs.editingMode !== 'viewing' &&
    !(container && refreshWriteBlocked(container))
  );
}

function lock(code: EditorWriteLockCode, reason: string): EditorWriteLock {
  return { code, reason };
}

/** The first state that refuses an edit at the selection, or null. No document is no lock. */
function deriveWriteLock(inputs: WriteLockInputs): EditorWriteLock | null {
  const { container, surface } = inputs;
  if (!surface) return null;
  if (container && refreshWriteBlocked(container)) {
    return lock(refreshGuardSet(container) ? 'refresh' : 'preview', writeBlockReason(container));
  }
  if (inputs.hostMode === 'view' || !surface.session.editable) {
    return lock('readOnly', READ_ONLY_WRITE_LOCK);
  }
  // Protection first: a protected document opens in the viewing mode, and leaving that mode
  // does not lift the protection, so protection is the reason a reader can act on.
  const protection = commandProtectionRefusal(TYPING, surface);
  if (protection) return lock('protected', protection.reason);
  if (inputs.editingMode === 'viewing') return lock('viewing', VIEWING_WRITE_LOCK);
  const toc = tocCommandRefusal(TYPING, surface);
  if (toc) return lock('tableOfContents', toc.reason);
  // The format probe also refuses run formatting over bound content, with the binding's
  // reason: that is the data-bound lock, not a content lock.
  const locked = contentLockFormatRefusal(FORMATTING, surface, contentLockPolicyFor(surface));
  if (locked) {
    return locked.reason === DATA_BOUND_REASON
      ? lock('dataBound', DATA_BOUND_REASON)
      : lock('contentLocked', locked.reason);
  }
  const { paragraphId, offset } = surface.state().selection.head;
  const part = partOfNodeId(surface.session, paragraphId);
  if (part && boundAtCaret(part, paragraphId, offset)) {
    return lock('dataBound', DATA_BOUND_REASON);
  }
  return null;
}

/**
 * Whether typing at the caret lands in a data-bound control (`w:dataBinding`, §17.5.2.6): a
 * block control around the paragraph, or an inline control the caret is strictly inside.
 * At an inline control's edge the text lands outside it, so the caret is free.
 */
function boundAtCaret(part: OoxmlPart, paragraphId: string, offset: number): boolean {
  if (isBoundAt(part, paragraphId)) return true;
  const paragraph = findNode(part, paragraphId);
  if (!paragraph || paragraph.kind !== 'paragraph') return false;
  const inside = contentControlsIn(paragraph);
  if (inside.length === 0) return false;
  const offsets = paragraphOffsetIndex(paragraph);
  return inside.some((entry) => {
    const at = offsets.spanOf(entry.node);
    return Boolean(at && at.start < offset && offset < at.end && isBoundAt(part, entry.node.id));
  });
}

/**
 * A reference-stable write-lock read: the same object while the code and the reason hold,
 * because the snapshot compares this field by reference.
 */
export function createWriteLockRead(): (inputs: WriteLockInputs) => EditorWriteLock | null {
  let last: EditorWriteLock | null = null;
  return (inputs) => {
    const next = deriveWriteLock(inputs);
    if (next && last && next.code === last.code && next.reason === last.reason) return last;
    last = next;
    return next;
  };
}
