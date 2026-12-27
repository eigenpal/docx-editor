// What a planned accept or reject was asked to decide, kept beside its ops.
//
// The ops name revision elements, and a plan adds elements the caller did not name, such as the
// other half of a move. The store does not need the difference; the event that reports a
// decision does.

import type { TreeDocOp } from '../store/store/tree-ops.ts';

/** Only the caller knows which review keys it explicitly chose. */
export type RevisionDecisionNote = readonly string[] | 'all';

// Staged batches are built once, after the write gate. Carry the intent on
// that local batch, never on individual operations sent through the store.
const decisions = Symbol('revision requests');
export function stagedDecisions(ops: TreeDocOp[], notes: RevisionDecisionNote[]) {
  if (notes.length) Object.defineProperty(ops, decisions, { value: notes });
  return ops;
}
export function revisionDecisionsIn(
  ops: readonly TreeDocOp[]
): readonly RevisionDecisionNote[] | undefined {
  const declared = (ops as { [decisions]?: RevisionDecisionNote[] })[decisions];
  if (declared) return declared;
  // A direct, unplanned store operation is a request for its own targets.
  return ops.some(
    (op) =>
      op.op === 'acceptRevision' ||
      op.op === 'rejectRevision' ||
      op.op === 'acceptAllRevisions' ||
      op.op === 'rejectAllRevisions'
  )
    ? []
    : undefined;
}
