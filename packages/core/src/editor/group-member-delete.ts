// Delete and cut of ONE shape selected inside a group: the group stays, without that shape.
//
// In suggesting mode a shape inside a drawing has no tracked deletion of its own: `w:del`
// (CT_RunTrackChange, ECMA-376 Part 1 §17.13.5.14) holds runs, and the whole group is one run. So
// the edit is proposed as the pair that a reviewer can accept or reject: the group as it was is
// struck. A w:ins (CT_RunTrackChange, §17.13.5.18) holds the edited group. A fragment
// paste gives its text, bookmarks and drawing ids fresh ones.

import { extractFragmentPackage, type StoryScope } from '@docx-editor.dev/core/store';
import type { TreeDocxSessionView } from '../binding/tree-session-contract.ts';
import { markOwnFragment } from '../store/store/clipboard-own-fragment.ts';
import { withDrawing } from '../store/store/clipboard-standalone-drawing.ts';
import type { HistoryGroup } from '../store/store/history-group.ts';
import { validateDrawingOp } from '../store/store/tree-op-drawings.ts';
import { withoutGroupMember } from '../store/store/tree-op-group-member.ts';
import type { RevisionAttributionInput, TreeDocOp } from '../store/store/tree-op-types.ts';
import { replacedDrawingPlan, type ImageIntentResult } from '../store/store/tree-package-images.ts';
import {
  groupHasReferences,
  GROUP_MEMBER_REFERENCE_REASON,
  selectedGroupMember,
} from './group-member-selection.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import {
  drawingCoverage,
  floatingDrawingEndingAt,
  selectPastedDrawing,
} from './surface-drawing-clipboard.ts';
import { partOfNodeId } from './surface-scope.ts';

/** Where a proposed copy of the group ends, so the surface can select it. */
export interface ProposedGroupEnd {
  readonly paragraphId: string;
  readonly offset: number;
}

const refused = (detail: string): ImageIntentResult => ({
  ok: false,
  reason: 'invalidArgs',
  detail,
});

/**
 * Propose the group `drawingNodeId` without its shape `memberNodeId`. `last-member` when the
 * group holds no other shape: the caller then proposes the deletion of the whole drawing.
 */
export function proposeGroupMemberDeletion(
  session: TreeDocxSessionView,
  scope: StoryScope,
  target: { readonly drawingNodeId: string; readonly memberNodeId: string },
  options: {
    readonly revision: RevisionAttributionInput;
    readonly actorId: string | undefined;
    readonly historyGroup: HistoryGroup | undefined;
    readonly gate: (ops: readonly TreeDocOp[]) => string | null;
  }
): { readonly result: ImageIntentResult; readonly end?: ProposedGroupEnd } | 'last-member' {
  const { drawingNodeId, memberNodeId } = target;
  const { revision, actorId, historyGroup } = options;
  const part = partOfNodeId(session, drawingNodeId) ?? session.part();
  const blockedDrawing = validateDrawingOp(part, { op: 'deleteDrawing', drawingNodeId });
  if (blockedDrawing) return { result: refused(blockedDrawing) };
  if (groupHasReferences(part, drawingNodeId))
    return { result: refused(GROUP_MEMBER_REFERENCE_REASON) };
  const pkg = session.currentPackage();
  const planned = withoutGroupMember(part, drawingNodeId, memberNodeId);
  if (planned === 'last-member') return planned;
  if (typeof planned === 'string') return { result: refused(planned) };
  const coverage = drawingCoverage(pkg, { drawingNodeId, ownerPartName: part.name });
  if (!coverage) return { result: refused('unknown-drawing') };
  const [paragraphId] = coverage.paragraphIds as [string];
  const plan = replacedDrawingPlan(part, drawingNodeId, {
    paragraphId,
    offset: coverage.startOffset,
    revision,
  });
  if (!plan) return { result: refused('unknown-drawing') };
  // The whole group is already proposed for deletion: there is no shape left to propose.
  if (!plan.op) return { result: { ok: true, change: null } };
  // Editing our own pending insertion changes it in place. Its surrounding marks stay put.
  if (plan.offset === coverage.startOffset) {
    const blocked = options.gate([{ op: 'deleteDrawingMember', drawingNodeId, memberNodeId }]);
    return {
      result: blocked ? refused(blocked) : session.deleteImage(scope, drawingNodeId, memberNodeId),
    };
  }
  const edited = withDrawing(pkg, part.name, planned.root.id, planned.root);
  const copy =
    edited && extractFragmentPackage(edited, { ...coverage, startOffset: 0, endOffset: 1 });
  if (!copy || !copy.ok) return { result: refused(copy ? copy.reason : 'unknown-drawing') };
  const blocked = options.gate([plan.op]);
  if (blocked) return { result: refused(blocked) };
  markOwnFragment(copy.bytes);
  const pasted = session.applyFragmentPaste(scope, {
    paragraphId,
    offset: plan.offset,
    afterNodeId: drawingNodeId,
    fragmentBytes: copy.bytes,
    lastMarkCovered: false,
    priorOps: [plan.op],
    revision,
    ...(actorId !== undefined ? { actorId } : {}),
    ...(historyGroup !== undefined ? { historyGroup } : {}),
  });
  if (!pasted.ok) return { result: pasted };
  return {
    result: { ok: true, change: pasted.change },
    ...(pasted.end ? { end: pasted.end } : {}),
  };
}

/** The group hooks that the image commands take from the surface. */
export function groupMemberHooks(surface: () => PaginatedSurface) {
  return {
    /** The shape selected inside the drawing, or null when the drawing itself is selected. */
    selectedMember: (drawingNodeId: string) => selectedGroupMember(surface(), drawingNodeId),
    /** Select the proposed copy of a group, so the next command reaches what the reader sees. */
    selectProposedGroup: ({ paragraphId, offset }: ProposedGroupEnd) => {
      const part = partOfNodeId(surface().session, paragraphId);
      const id = part && floatingDrawingEndingAt(part, paragraphId, offset);
      if (id) selectPastedDrawing(surface(), id, paragraphId);
      else {
        const at = { paragraphId, offset };
        surface().setSelection({ anchor: at, head: at });
      }
    },
  };
}
