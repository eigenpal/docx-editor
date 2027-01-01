// The automation port a preview fork writes through.
//
// The headless store port over the fork's scratch store, with every decision the planner or the
// commit asks of a port taken from the LIVE editor, so a batch means the same thing in the fork
// and when the commit replays it:
//
// - Suggesting mode. The live surface attributes an untracked document write to the editor's
//   author and lands a replacement after the struck words; the fork does the same with the same
//   pure functions, against its own tree. A runtime's own `TrackMineOnly` ops already carry
//   their revision and pass through unchanged, as they do in the live surface.
// - Collaboration. Writes run under the live session's actor, so a comment or revision id the
//   fork mints is the id the commit mints, and the planner hears the same `collaborative` flag.
// - Refusals. The live surface's mode rules (protection, a generated table of contents, viewing)
//   are asked of the live surface itself, the collaboration gate of the live session, and a
//   comment outside the body or a write without the review module refuses as it does live.
//   What the live editor would refuse never shows in a preview that could not commit. The mode
//   rules read the blocks of the fork, because an earlier sync of the callback may have proposed
//   the block that this one removes, and the refusal carries the code that the live host gives.

import type { AutomationDocumentPort, AutomationStagedOps } from '../automation/document-port.ts';
import { packageStorePort } from '../automation/server-host.ts';
import { DEFAULT_REVISION_MARKUP } from '../contracts/revision-markup.ts';
import { contentProjectionOf } from './surface-review-view.ts';
import { runWithTransactionActor } from '../store/package/actor-scoped-ids.ts';
import { findNode } from '../store/package/ooxml-edit.ts';
import type { StoryScope, TreePackageStore } from '../store/store/tree-package-store.ts';
import type { TreeDocOp } from '../store/store/tree-ops.ts';
import type { PaginatedSurface, ScaleMutableSurface } from './paginated-surface-contract.ts';
import type { OoxmlParagraphNode, OoxmlPart } from '../store/package/ooxml-tree.ts';
import { automationRefusal, publicRefusal } from './diagnostic-codes.ts';
import type { PaginatedSurfaceRuntimeOptions } from './surface-runtime-options.ts';
import { suggestingBlocksIn } from './surface-suggesting-structure.ts';
import {
  attributeTrackedOps,
  isTrackedEdit,
  suggestedRevisionOf,
  trackedReplacementLanding,
} from './surface-tracked-ops.ts';

const REVIEW_REQUIRED = 'review-module-required';
const UNSUPPORTED = 'preview-operation-unsupported';

/**
 * The fork's port. `display` is read per write, so a markup setting the reader changes while
 * the callback runs applies, as it would to the live editor.
 *
 * @internal
 */
export function previewForkPort(
  store: TreePackageStore,
  surface: PaginatedSurface,
  display: () => PaginatedSurfaceRuntimeOptions
): AutomationDocumentPort {
  // A preview edits a fork of the open file. It shares the live reader's
  // decision, and modeRefusal below still checks each write.
  const base = packageStorePort(store, undefined, undefined, {
    readOnlyRecommendation: surface.editingMode() === 'view' ? 'view' : 'edit',
  });
  const live = surface as ScaleMutableSurface;
  const collaboration = surface.collaborationSession();
  const actor = collaboration?.identity.actorId;
  const review = () => display().reviewModel !== undefined;
  const formattingTracked = (): boolean =>
    (display().revisionMarkup ?? DEFAULT_REVISION_MARKUP).trackFormatting &&
    !surface.session.trackingSettings().doNotTrackFormatting;
  const fork = {
    currentPackage: () => store.currentPackage(),
    part: () => partsOf(store)[0]!,
    storyParts: () => partsOf(store),
  };
  const collaborationRefusal = (ops: readonly TreeDocOp[], scope: StoryScope): string | null => {
    const refusal = collaboration?.gateOperations(ops, scope) ?? null;
    return refusal === null ? null : publicRefusal(refusal);
  };
  const modeRefusal = (ops: readonly TreeDocOp[], packageEdits: boolean): string | null => {
    const blocks = suggestingBlocksIn(fork, surface.author());
    const refusal = live.automationWriteRefusal(ops, packageEdits, blocks);
    return refusal === null ? null : automationRefusal(refusal, review());
  };
  const attributed = (ops: readonly TreeDocOp[]): readonly TreeDocOp[] => {
    const revision = suggestedRevisionOf(surface);
    return revision ? attributeTrackedOps(ops, revision, formattingTracked()) : ops;
  };
  return {
    ...base,
    collaborative: () => !!collaboration,
    trackedRangeReplacement: () => !collaboration,
    suggesting: () => surface.editingMode() === 'suggest',
    suggestedRevision: () => (review() ? suggestedRevisionOf(surface) : null),
    trackedOps: attributed,
    revisionDisplayMode: () => contentProjectionOf(surface),
    replacementLanding(paragraphId, start, end) {
      const revision = suggestedRevisionOf(surface);
      if (!revision) return null;
      if (end <= start) return start;
      const paragraph = paragraphInFork(store, paragraphId);
      if (!paragraph) return start;
      return trackedReplacementLanding(paragraph, start, end, revision.author, revision.date);
    },
    apply(staged: AutomationStagedOps, scope, packageEdits = [], requiresReview = false) {
      // The live surface's order: its mode rules, the review module, then attribution and the
      // collaboration gate on the ops as they will be written.
      let refusal = modeRefusal([], false);
      if (refusal !== null) return { ok: false, reason: refusal };
      if (requiresReview && !review()) return { ok: false, reason: REVIEW_REQUIRED };
      const result = runWithTransactionActor(actor, () =>
        base.apply(
          (relate) => {
            const ops = staged(relate);
            if (ops === null) return null;
            refusal = modeRefusal(ops, packageEdits.length > 0);
            if (refusal !== null) return null;
            const written = attributed(ops);
            if (written.some(isTrackedEdit) && !review()) refusal = REVIEW_REQUIRED;
            else refusal = collaborationRefusal(written, scope);
            return refusal === null ? written : null;
          },
          scope,
          packageEdits
        )
      );
      return refusal !== null ? { ok: false, reason: refusal } : result;
    },
    applyCommentWrites(writes, scope) {
      const refusal = modeRefusal([], false);
      if (refusal !== null) return { ok: false, reason: refusal };
      // The live editor's comment lane is the body's: a comment anywhere else refuses there.
      if (scope.kind !== 'body') return { ok: false, reason: 'unsupported-story' };
      if (!review()) return { ok: false, reason: REVIEW_REQUIRED };
      const gated = collaborationRefusal([], scope);
      if (gated !== null) return { ok: false, reason: gated };
      return runWithTransactionActor(actor, () => base.applyCommentWrites(writes, scope));
    },
    applyCustomNodeWrite: () => ({ ok: false, reason: UNSUPPORTED }),
    applyLifecycle: () => ({ ok: false, reason: UNSUPPORTED }),
  };
}

/** A paragraph of the fork by id, in the body first and then in any other story part. */
function paragraphInFork(store: TreePackageStore, paragraphId: string): OoxmlParagraphNode | null {
  for (const part of partsOf(store)) {
    const node = findNode(part, paragraphId);
    if (node?.kind === 'paragraph') return node;
  }
  return null;
}

/** The parts of the fork that have a tree, with the body first. */
function partsOf(store: TreePackageStore): readonly OoxmlPart[] {
  const pkg = store.currentPackage();
  const main = pkg.parts.get(pkg.mainDocumentPart);
  const parts = main ? [main, ...pkg.parts.values()] : [...pkg.parts.values()];
  return parts.filter((part) => part.root);
}
