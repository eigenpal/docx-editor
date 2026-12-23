import type { RevisionDecisionNote } from '../automation/revision-decision-notes.ts';
import type { ResolutionOptions } from '../store/store/revision-resolution-effects.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import type { EditorCollaborationSession } from '../collaboration/index.ts';
import type { StoryScope } from '../store/store/tree-package-store.ts';
import type { ReviewWriteIntent } from './paginated-surface-contract.ts';

/**
 * The review writes a replica admits, and nothing else.
 *
 * FAIL CLOSED, including for an unnamed intent. Review writes reach the store directly instead of
 * through `applyTreeOps`, and the ones that graft a package and swap the shell record no primitive
 * effects, so they replicate as nothing at all — the peer keeps a `commentReference` naming a
 * comment it never got, which is a corrupt document produced silently. A refusal the user can see
 * is the better failure. Add an intent here only with a two-replica test behind it.
 *
 * Every admitted intent has two-replica coverage. The set stays fail-closed so each new
 * review write declares itself before a replica carries it.
 */
export const REPLICABLE_REVIEW_WRITES: ReadonlySet<ReviewWriteIntent> = new Set<ReviewWriteIntent>([
  'comment-add',
  'comment-delete',
  'comment-reply',
  'comment-resolve',
  'comment-edit',
  'package-scoped',
  'revision-resolve',
  'revision-attribution',
]);

/** Review callbacks build their own ops, so check readiness before letting one run. */
export function reviewWriteRefusal(
  session: EditorCollaborationSession | undefined,
  intent: ReviewWriteIntent | undefined,
  scope: () => StoryScope
) {
  if (!session) return null;
  if (!intent || !REPLICABLE_REVIEW_WRITES.has(intent))
    return 'experimental-collaboration-body-text-only';
  return session.gateOperations([], scope());
}

// Only the internal decision commands supply a request and consume resolver
// effects. Keep both off the public surface and the serialized operations.
type Write = Parameters<PaginatedSurface['commitReviewOps']>[0];
type DecisionWrite = ((
  token: symbol | undefined,
  capture?: ResolutionOptions
) => ReturnType<Write>) & {
  readonly decisions?: readonly RevisionDecisionNote[];
};
export function commitDecision(
  surface: Pick<PaginatedSurface, 'commitReviewOps'>,
  decisions: readonly RevisionDecisionNote[],
  run: DecisionWrite
) {
  return surface.commitReviewOps(Object.assign(run, { decisions }), 'revision-resolve');
}

export function decisionWrite(run: Write): DecisionWrite {
  return run;
}
