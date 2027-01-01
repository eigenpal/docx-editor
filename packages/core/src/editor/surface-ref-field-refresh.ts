// Save-time REF result refresh for a paginated surface.

import type { TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import {
  type NumberingIndex,
  type RevisionDisplayMode,
  type SemanticLayout,
  type StyleCascadeTable,
} from '@docx-editor.dev/core/layout';
import type { StoryScope, TreeDocOp } from '@docx-editor.dev/core/store';
import {
  lazyPageRefNumbers,
  pageRefPaintedLiveFromLayout,
  planNoteRefFieldResultRefreshes,
  planRefFieldResultRefreshAsPainted,
  type PageRefPaintedLive,
} from '../layout/field-ref-refresh.ts';
import type { EditorCollaborationSession } from '../collaboration/index.ts';
import { runWithTransactionActor } from '../store/package/actor-scoped-ids.ts';
import { runOutsideSharedUndo } from '../store/package/canonical-primitive-capture.ts';

/**
 * The collaboration session a save refresh writes through. The rewrite is an ordinary
 * journaled commit, so every peer and every later joiner reads the refreshed results.
 */
export type RefFieldRefreshCollaboration = Pick<
  EditorCollaborationSession,
  'gateOperations' | 'identity'
>;

const BODY_STORY = { kind: 'body' } as const;

/**
 * Refresh stale REF results in the body and notes in one transaction. Reading the package
 * directly avoids opening note stores for planning. No changes means no revision bump.
 * The refresh adds no undo step. Viewing and a non-editable session write nothing.
 * Collaborative sessions check every group before applying any edits. A refused gate
 * leaves every cached result untouched and returns false.
 */
export function refreshSurfaceRefFieldResults(input: {
  readonly session: TreeDocxSessionView;
  readonly editingMode: 'edit' | 'suggest' | 'view';
  /** The collaboration session, when the editor is in one. */
  readonly collaboration: RefFieldRefreshCollaboration | undefined;
  readonly needsPrintLayout: boolean;
  readonly layout: SemanticLayout;
  readonly canonicalUnfilteredLayout: () => SemanticLayout;
  readonly styleCascade: StyleCascadeTable | undefined;
  readonly numberingIndex: NumberingIndex;
  readonly displayMode: RevisionDisplayMode;
}): boolean {
  const { session } = input;
  if (input.editingMode === 'view' || !session.editable) return true;

  // The canonical layout is expensive and most documents contain no PAGEREF. Defer it until
  // the planner asks for its first target; ordinary REF-only saves never build it.
  let printed: SemanticLayout | undefined;
  const pages = () =>
    (printed ??= input.needsPrintLayout ? input.canonicalUnfilteredLayout() : input.layout);
  const pageRefPageNumberOf = lazyPageRefNumbers(pages);
  // The verdict each PAGEREF painted, read off the same pages the number comes from.
  let painted: PageRefPaintedLive | undefined;
  const pageRefPaintedLive: PageRefPaintedLive = (pageRef) => {
    painted ??= pageRefPaintedLiveFromLayout(pages());
    return painted(pageRef);
  };
  const refreshOptions = {
    package: session.currentPackage(),
    styleCascade: input.styleCascade,
    numberingIndex: input.numberingIndex,
    displayMode: input.displayMode,
    pageRefPageNumberOf,
  };
  const bodyOp = planRefFieldResultRefreshAsPainted(
    session.part(),
    refreshOptions,
    pageRefPaintedLive
  );
  const notePlans = planNoteRefFieldResultRefreshes(session.part(), refreshOptions);
  if (!bodyOp && notePlans.length === 0) return true;
  const groups: { scope: StoryScope; ops: readonly TreeDocOp[] }[] = [];
  if (bodyOp) groups.push({ scope: BODY_STORY, ops: [bodyOp] });
  for (const plan of notePlans) {
    groups.push({ scope: { kind: 'notesPart', noteKind: plan.noteKind }, ops: [plan.op] });
  }
  // The refresh rewrites cached field results so the file matches the painted pages: REF
  // (ECMA-376 Part 1, 17.16.5.51) and PAGEREF (17.16.5.45) results after a `w:fldChar`
  // separate (CT_FldChar, 17.16.18) or inside `w:fldSimple` (CT_SimpleField, 17.16.19). It is
  // not a user edit, so it adds no undo step: undo after a save reverses the last edit.
  // Undo restores package snapshots, so a later undo or redo stays consistent; a restored
  // stale result is refreshed again at the next save.
  const { collaboration } = input;
  if (!collaboration)
    return session.applyTreeOpsAtomic(groups, { recordsHistory: false }).committed;
  // In a session the refresh replicates like any edit: the gate answers readiness for every
  // group, and the actor binds the commit. A refused gate keeps the cached results and says so.
  // NOTEREF (§17.16.5.40) results then save the same in a session as outside one.
  for (const group of groups) {
    if (collaboration.gateOperations(group.ops, group.scope) !== null) return false;
  }
  // Shared undo records nothing either (#2500): no participant's undo takes the refresh back.
  const actor = collaboration.identity.actorId;
  return runWithTransactionActor(actor, () =>
    runOutsideSharedUndo(() => session.applyTreeOpsAtomic(groups, { recordsHistory: false }))
  ).committed;
}
