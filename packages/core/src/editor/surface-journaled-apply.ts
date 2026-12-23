import type { ResolutionOptions } from '../store/store/revision-resolution-effects.ts';
// The surface's journaled write: the collaboration gate, the actor, and the history token on
// every commit, plus document setup (see `markDocumentSetupEdit`).
//
// In a collaboration session, setup commits first and on its own, outside shared undo: a
// participant's undo of the edit that first needed a built-in style must not take that style
// from content other participants added since. The same session repairs the duplicate setup
// styles a merge can leave when two participants add one while apart.

import type { TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import type { EditorCollaborationSession } from '../collaboration/index.ts';
import {
  DEPENDENCY_KEY_IDS,
  ORIGIN_IDS,
  type HistoryGroup,
  type StoryScope,
  type TreeDocOp,
  type TreeModelChange,
} from '@docx-editor.dev/core/store';
import { runOutsideSharedUndo } from '../store/package/canonical-primitive-capture.ts';
import { isDocumentSetupEdit } from '../store/package/style-definition-edit.ts';
import { duplicateSetupStylesEdit } from '../store/package/setup-style-repair.ts';
import { FIELD_CODE_SPLIT_REFUSAL, opsAddFieldCodeMark } from './hidden-mark-joins.ts';
import { partOfNodeId } from './surface-scope.ts';
import type { StablePositions } from './surface-stable-positions.ts';
import { customizeTocStyles, type TocChanges } from '../store/package/toc-customize.ts';
import { tocStyleEdits } from '../store/package/toc-style-edit.ts';

type ApplyTreeOps = TreeDocxSessionView['applyTreeOps'];
type PackageEdits = NonNullable<Parameters<ApplyTreeOps>[4]>['packageEdits'];

export interface JournaledApplyDeps {
  readonly session: TreeDocxSessionView;
  readonly collaboration: EditorCollaborationSession | undefined;
  /** The history group of the commit in flight, if any. */
  readonly historyGroup: () => HistoryGroup | undefined;
  readonly tocWidth: (id: string) => number | undefined;
  readonly defaultScope: () => StoryScope;
  /** Whether this editor may write now (not viewing, editable). Gates the repair. */
  readonly canRepair: () => boolean;
  /** Run a task after the current one. */
  readonly later: (task: () => void) => void;
  /** Told each commit, so layout knows when text positions on the screen still hold. */
  readonly positions?: Pick<StablePositions, 'noteCommit'>;
}

export function createJournaledApply(deps: JournaledApplyDeps) {
  const { session, collaboration } = deps;
  let operationCounter = 0;

  const optionsFor = (packageEdits: PackageEdits, historyToken: HistoryGroup | undefined) => {
    if (!collaboration) return { packageEdits, historyToken };
    operationCounter += 1;
    const actorId = collaboration.identity.actorId;
    return {
      packageEdits,
      origin: ORIGIN_IDS.mutationHuman,
      actorId,
      operationId: `${actorId}:${collaboration.sessionId}:browser:${operationCounter}`,
      recordsHistory: false,
      historyToken,
    };
  };

  /** Commit setup edits on their own, outside shared undo. */
  const commitSetup = (edits: PackageEdits, scope: StoryScope) =>
    runOutsideSharedUndo(() =>
      session.applyTreeOps([], undefined, undefined, scope, optionsFor(edits, undefined))
    );

  /**
   * Gate and attribute a write the way typing does, without the TOC-read-only rule. Every
   * write refuses here when it would add a paragraph mark inside field codes
   * (`opsAddFieldCodeMark`).
   *
   * Refresh rewrites TOC result paragraphs, so the surface's `applyOps` would refuse the write
   * that exists to update them. The collaboration gate and the actor still apply.
   */
  function apply(
    ops: readonly TreeDocOp[],
    selectionBefore?: Parameters<ApplyTreeOps>[1],
    selectionAfter?: Parameters<ApplyTreeOps>[2],
    scope: StoryScope = deps.defaultScope(),
    packageEdits?: PackageEdits,
    tocChanges?: TocChanges,
    capture?: ResolutionOptions
  ): ReturnType<ApplyTreeOps> {
    const refusal =
      collaboration?.gateOperations(ops, scope) ??
      (opsAddFieldCodeMark((id) => partOfNodeId(session, id), ops)
        ? FIELD_CODE_SPLIT_REFUSAL
        : null);
    if (refusal) return { committed: false, rejected: true, opCount: 0, reason: refusal };
    packageEdits = withTocRowStyles(ops, packageEdits, tocChanges);
    const setup = collaboration ? (packageEdits ?? []).filter(isDocumentSetupEdit) : [];
    if (setup.length > 0) {
      const result = commitSetup(setup, scope);
      if (result.rejected) return result;
    }
    const rest = packageEdits?.filter((edit) => !setup.includes(edit));
    const before = session.currentPackage();
    // The group of the commit in flight travels with the transaction into local history and,
    // through the journal, to the collaboration undo authority.
    const result = session.applyTreeOps(ops, selectionBefore, selectionAfter, scope, {
      ...optionsFor(rest?.length ? rest : undefined, deps.historyGroup()),
      ...capture,
    });
    // A package edit can change anything, so it is never a format-only commit.
    if (result.committed) {
      deps.positions?.noteCommit(rest?.length ? [] : ops, before, session.currentPackage());
    }
    return result;
  }

  /**
   * A TOC insert or rebuild names `TOC1` to `TOC9` on its rows, so it also defines the levels
   * the document lacks (#2353). A session never creates the styles part (`hyperlinkStyleFor`).
   */
  function withTocRowStyles(
    ops: readonly TreeDocOp[],
    edits: PackageEdits,
    changes?: TocChanges
  ): PackageEdits {
    const levels = ops.flatMap((op) =>
      op.op === 'insertToc' || op.op === 'replaceTocResult'
        ? op.entries.map((entry) => entry.level)
        : []
    );
    if (changes?.size) {
      levels.push(...changes.keys());
      edits = [...(edits ?? []), customizeTocStyles(changes)];
    }
    if (levels.length === 0) return edits;
    const tocId = ops.find((op) => op.op === 'replaceTocResult')?.tocId;
    const styles = tocStyleEdits(session.currentPackage(), levels, {
      createPart: !collaboration,
      tocId,
      widthPt: tocId ? deps.tocWidth(tocId) : undefined,
    });
    return styles.length > 0 ? [...styles, ...(edits ?? [])] : edits;
  }

  /** In a session, remove the duplicate setup styles a merge left. Safe to call often. */
  function repairSetupStyles(): void {
    if (!collaboration || !deps.canRepair()) return;
    if (collaboration.gateOperations([], { kind: 'body' })) return;
    const edit = duplicateSetupStylesEdit(session.currentPackage());
    if (edit) commitSetup([edit], { kind: 'body' });
  }

  let repairQueued = false;
  /**
   * After a change from another participant: repair once that change has settled. A change
   * narrowed to the main story's paragraphs (remote typing) cannot reach the styles part.
   */
  function noteRemoteChange(change: Pick<TreeModelChange, 'dependencyKeys'>): void {
    if (!collaboration || repairQueued) return;
    const keys = change.dependencyKeys;
    if (keys.length > 0 && keys.every((key) => key === DEPENDENCY_KEY_IDS.story)) return;
    repairQueued = true;
    deps.later(() => {
      repairQueued = false;
      repairSetupStyles();
    });
  }

  return { apply, noteRemoteChange };
}
