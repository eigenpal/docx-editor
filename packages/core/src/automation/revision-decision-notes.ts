// What a planned accept or reject was asked to decide, kept beside its ops.
//
// The ops name revision elements, and a plan adds elements the caller did not name, such as the
// other half of a move. The store does not need the difference; the event that reports a
// decision does.

import type { TreeDocOp } from '../store/store/tree-ops.ts';

/** One accept or reject decision and what it was asked to decide. */
export interface RevisionDecisionNote {
  readonly action: 'accept' | 'reject';
  readonly ops: readonly TreeDocOp[];
  /**
   * The review keys the caller named. `'all'` when it asked for every change in reach, and
   * `'targets'` when it asked for exactly the changes its ops name.
   */
  readonly asked: ReadonlySet<string> | 'all' | 'targets';
  /** Keys of unnamed changes that go with content the decision removes. */
  readonly swept?: ReadonlySet<string>;
}

const notes = new WeakMap<TreeDocOp, RevisionDecisionNote>();

/** Keep what `ops` was asked to decide. Returns `ops`. */
export function noteRevisionDecision(
  action: 'accept' | 'reject',
  ops: readonly TreeDocOp[],
  asked: readonly string[] | 'all',
  swept: readonly string[] | undefined
): readonly TreeDocOp[] {
  const note = revisionDecisionNote(action, ops, asked, swept);
  for (const op of ops) notes.set(op, note);
  return ops;
}

export function revisionDecisionNote(
  action: 'accept' | 'reject',
  ops: readonly TreeDocOp[],
  asked: readonly string[] | 'all',
  swept?: readonly string[]
): RevisionDecisionNote {
  return {
    action,
    ops,
    asked: asked === 'all' ? asked : new Set(asked),
    ...(swept ? { swept: new Set(swept) } : {}),
  };
}

/** The decisions in a batch of ops, or undefined when it holds none. */
export function revisionDecisionsIn(
  ops: readonly TreeDocOp[]
): readonly RevisionDecisionNote[] | undefined {
  const found = new Set<RevisionDecisionNote>();
  for (const op of ops) {
    const accepts = op.op === 'acceptRevision' || op.op === 'acceptAllRevisions';
    if (!accepts && op.op !== 'rejectRevision' && op.op !== 'rejectAllRevisions') continue;
    found.add(
      notes.get(op) ?? { action: accepts ? 'accept' : 'reject', ops: [op], asked: 'targets' }
    );
  }
  return found.size > 0 ? [...found] : undefined;
}
