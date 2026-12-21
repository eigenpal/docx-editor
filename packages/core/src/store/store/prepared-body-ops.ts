import { isCanonicalPrimitiveCaptureActive } from '../package/canonical-primitive-capture.ts';
import { readDocumentProtection } from '../package/document-protection.ts';
import type { ContentLockPolicy } from '../package/ooxml-edit.ts';
import type { OoxmlPart } from '../package/ooxml-tree.ts';
import { interiorOpCount, preparedBodyRemoval } from './whole-body-removal.ts';
import { preparedBodyFormat, startsPreparedFormat } from './prepared-body-format.ts';
import { applySplitTrackedOp } from './split-cut-tracker.ts';
import { applyBookmarkPairRemovals, bookmarkPairRunEnd } from './tree-op-bookmarks.ts';
import type { TransactionContext } from './tree-store.ts';
import type { TreeDocOp, TreeOpResult } from './tree-op-types.ts';
import { validateTreeOp } from './tree-op-validate.ts';

// An optional private transaction hook. Other stores and collaborative
// transactions fall back to applying each edit with the usual checks.
const batch = Symbol('prepared body operations');
type Batch = { [batch]?: (ops: readonly TreeDocOp[]) => boolean };
export function bodyBatchHandler(apply: NonNullable<Batch[typeof batch]>): Batch {
  return { [batch]: apply };
}

/**
 * The prepared result for a batch of a local transaction, or null to apply each op.
 *
 * A run of enclosed w:bookmarkStart (CT_Bookmark, ECMA-376 Part 1 §17.13.6.2) and
 * w:bookmarkEnd (CT_MarkupRange, §17.13.6.1) pair removals leaves in one rebuild. A
 * collaboration journal needs each primitive, and enforced w:documentProtection
 * (CT_DocProtect, §17.15.1.29) needs the gates of each op, so both apply each op.
 */
export function preparedBatch(
  target: OoxmlPart,
  settings: OoxmlPart | null | undefined,
  ops: readonly TreeDocOp[],
  contentLockPolicy: ContentLockPolicy | undefined
): TreeOpResult | null {
  const prepared =
    preparedBodyFormat(target, settings, ops) ?? preparedBodyRemoval(target, settings, ops);
  if (prepared) return prepared;
  if (isCanonicalPrimitiveCaptureActive() || readDocumentProtection(settings?.root).enforced)
    return null;
  const options = { deferValidation: true, ...(contentLockPolicy ? { contentLockPolicy } : {}) };
  const validate = (op: TreeDocOp) => validateTreeOp(target, op, options);
  const removed = applyBookmarkPairRemovals(target, ops, validate, options);
  // The split-cut tracker notes the batch as it notes each removal: the dirty paragraphs.
  return removed?.ok ? applySplitTrackedOp(target.name, ops[0]!, target, () => removed) : null;
}

export function tryPreparedBodyOps(ctx: TransactionContext, ops: readonly TreeDocOp[]): boolean {
  if (startsPreparedFormat(ops[0]))
    return (ctx as TransactionContext & Batch)[batch]?.(ops) === true;
  return tryBodyRemoval(ctx, ops);
}

export function tryBodyRemoval(ctx: TransactionContext, ops: readonly TreeDocOp[]): boolean {
  const interior = interiorOpCount(ops);
  if (!interior && ops[0]?.op !== 'deleteBookmark' && ops[0]?.op !== 'deleteBlock') return false;
  // Validate the exact removal prefix. The same transaction still checks
  // every insert, split and format operation against the retained paragraph.
  const next =
    interior ||
    ops.findIndex(
      (op) => op.op !== 'deleteBookmark' && op.op !== 'deleteBlock' && op.op !== 'deleteText'
    );
  const prefix = next < 0 ? ops : ops.slice(0, next);
  const apply = (ctx as TransactionContext & Batch)[batch];
  let applied = prefix.length;
  if (!apply?.(prefix)) {
    // A partial range first removes its enclosed bookmark pairs.
    applied = interior ? 0 : bookmarkPairRunEnd(ops, 0);
    if (applied < 2 || applied === prefix.length || !apply?.(ops.slice(0, applied))) return false;
  }
  for (let i = applied; i < ops.length; i++) ctx.apply(ops[i]!);
  return true;
}
