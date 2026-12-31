// Guarded image mutation commits for the paginated surface (task 13 fix round 1).
//
// Routes drawing tree ops and package image intents through the same applyOps / commit path
// as keystrokes — viewing refusal, suggesting attribution, and layout/paint refresh.

import { proposeGroupMemberDeletion, type ProposedGroupEnd } from './group-member-delete.ts';
import type { TreeApplyResult, TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import type { SemanticSelection } from '@docx-editor.dev/core/layout';
import type { StoryScope } from '@docx-editor.dev/core/store';
import type { ImageDecodePort, SupportedImageMime } from '../store/package/image-resources.ts';
import { carryIndexToHistoryRoot } from '../store/package/ooxml-edit.ts';
import { paragraphIndexIn } from '../layout/document-order.ts';
import { turnedDrawingsApply } from '../layout/inline-drawing-source.ts';
import { storyParagraphOrder } from './surface-scope.ts';
import {
  plainRangeAcceptsPicture,
  scopedInsertImageRefusal,
} from '../store/store/insert-image-scope.ts';
import { pictureRangeRefusal } from '../store/store/picture-range-scope.ts';
import { previewRangeDeletion } from '../store/store/range-deletion-preview.ts';
import { wholeBodyBlockRemoval } from '../store/store/whole-body-removal.ts';
import {
  insertImageRefusal,
  type InsertImageInput,
  type ApplyImagePropertiesInput,
  type ImageIntentResult,
} from '../store/store/tree-package-images.ts';
import type { DrawingTreeDocOp, TreeDocOp } from '../store/store/tree-op-types.ts';
import type { SurfaceEditingMode } from './paginated-surface-contract.ts';
import { resizesDiagram } from '../store/store/tree-package-diagram-frame.ts';
import { objectFrameLocks } from './inline-object-resize.ts';
import { partOfNodeId } from './surface-scope.ts';
import { currentFieldResultsMode } from '../store/package/field-result-mode.ts';
import {
  createEmbeddedObjectOps,
  type SurfaceEmbeddedObjectOps,
} from './surface-embedded-object-ops.ts';

/**
 * What a host may set on a surface image insert.
 *
 * The decode port and the collaboration actor are the SURFACE's to supply. An actor a host
 * could pass would be a second identity for the same mint, which is the thing actor-scoped
 * allocation exists to prevent.
 */
export type SurfaceInsertImageInput = Omit<
  InsertImageInput,
  'decodePort' | 'actorId' | 'priorOps'
> & {
  /**
   * The picture replaces the selected range, as typed text does: the range goes in the same
   * transaction, and the picture lands where the range collapses. `paragraphId` and `offset`
   * are ignored while the selection is a range. In suggesting mode the range is struck and the
   * picture goes after it.
   */
  readonly replaceSelection?: boolean;
};

/** Where a surface image insert goes, for its dry run. @internal */
export type SurfaceInsertImagePoint = Pick<
  InsertImageInput,
  'paragraphId' | 'offset' | 'replaceDrawingNodeId'
> &
  Pick<SurfaceInsertImageInput, 'replaceSelection'>;

const VIEWING_REFUSAL = 'the document is open for viewing';
/**
 * A fixed date for the insert dry run. The date can decide where a tracked insert goes next to
 * the author's own recent suggestion, but not whether it applies.
 */
const DRY_RUN_DATE = '2000-01-01T00:00:00Z';
const SUGGESTING_IMAGE_REFUSAL = 'image changes are not supported in suggesting mode';
const TRACKED_AUTHOR_REFUSAL = 'tracked changes need a non-empty author';

export function createImageOps(deps: {
  session: TreeDocxSessionView;
  applyOps: (
    ops: readonly DrawingTreeDocOp[],
    before?: { paragraphId: string; start: number; end: number } | null,
    after?: { paragraphId: string; start: number; end: number } | null
  ) => TreeApplyResult;
  commit: (
    run: () => TreeApplyResult | boolean,
    selectionAfter?: () => SemanticSelection | null,
    options?: { readonly selectsDrawing?: boolean }
  ) => void;
  storyScope: () => StoryScope;
  outsidePromptAt?: (paragraphId: string, offset: number) => boolean;
  selectionMark: () => { paragraphId: string; start: number; end: number } | null;
  editingMode: () => SurfaceEditingMode;
  author: () => string | undefined;
  trackedDate: () => string;
  decodePort: () => ImageDecodePort;
  /**
   * The collaboration actor, or undefined when none is attached.
   *
   * Handed DOWN as a value rather than bound around the call: both image entries await a
   * decode before they mint, and `runWithTransactionActor` is ambient and synchronous, so a
   * wrap here would be unbound by the time `wp:docPr/@id` is taken.
   */
  actorId: () => string | undefined;
  /** The history group of the command in flight, for the embedded object lanes. */
  historyGroup?: () => import('../store/store/history-group.ts').HistoryGroup | undefined;
  /** Run a write in the editor's field-result mode, which an await leaves behind. */
  inFieldScope?: <T>(run: () => T) => T;
  /** Open the undo selection entry of a write; the returned call closes it. */
  beginSelectionHistory?: () => () => void;
  /** The current selection. */
  selection?: () => SemanticSelection;
  /**
   * Place the selection after a committed picture insert, given the selection the insert
   * started from. It runs before the undo selection entry closes, so redo returns to it.
   */
  afterInsert?: (
    result: ImageIntentResult,
    input: SurfaceInsertImageInput,
    started: SemanticSelection
  ) => void;
  /**
   * The deletion of the selected range and the point where its replacement lands, or null when
   * the selection is collapsed. Read before the decode: the commit guard refuses the insert if
   * the selection or the document moves before the picture commits. In suggesting mode the
   * ops are tracked deletions dated `date`, the date of the picture's own insertion.
   */
  selectionReplacement?: (date: string) => {
    readonly ops: readonly TreeDocOp[];
    readonly at: { readonly paragraphId: string; readonly offset: number };
    /** `left` when the range ends in a content-control prompt: the picture goes before it. */
    readonly bias?: 'left';
    /** A store-style refusal detail when the picture cannot replace this range. */
    readonly refusal?: string;
  } | null;
  /** End a cell rectangle selection after a picture replaced its first cell. */
  clearCellSelection?: () => void;
  /** The shape selected inside the group drawing `drawingNodeId`, or null (`groupMemberHooks`). */
  selectedMember?: (drawingNodeId: string) => string | null;
  /** Select a group copy that a proposal inserted, which ends at this position. */
  selectProposedGroup?: (end: ProposedGroupEnd) => void;
  /** Why collaboration cannot carry these ops, or null. */
  collaborationGate?: (ops: readonly TreeDocOp[], scope: StoryScope) => string | null;
}): SurfaceEmbeddedObjectOps & {
  applyDrawingOps: (ops: readonly DrawingTreeDocOp[]) => TreeApplyResult;
  applyImageProperties: (input: ApplyImagePropertiesInput) => ImageIntentResult;
  deleteImage: (drawingNodeId: string) => ImageIntentResult;
  insertImage: (input: SurfaceInsertImageInput) => Promise<ImageIntentResult>;
  insertImageRefusal: (input: SurfaceInsertImagePoint) => string | null;
  replaceImage: (
    drawingNodeId: string,
    bytes: Uint8Array,
    mime: SupportedImageMime,
    options: {
      readonly expectedPackageRevision: number;
      readonly commitGuard?: () => boolean;
    }
  ) => Promise<ImageIntentResult>;
} {
  let lastDryRun: { part: object; key: string; result: string | null } | null = null;
  let lastRangeDryRun: { part: object; key: string; result: string | null } | null = null;
  /**
   * The dry run of a picture that replaces the selected range: the range's deletion ops, then
   * the insert where the range collapses, on the part as it stands.
   */
  function rangeReplacementRefusal(
    replacement: NonNullable<ReturnType<NonNullable<typeof deps.selectionReplacement>>>,
    author: string | undefined
  ): string | null {
    const { at, ops, bias } = replacement;
    if (replacement.refusal) return replacement.refusal;
    const part = partOfNodeId(deps.session, at.paragraphId) ?? deps.session.part();
    const gate = deps.collaborationGate?.(ops, deps.storyScope());
    if (gate) return gate;
    const key = JSON.stringify([ops, at, bias ?? '', author ?? '', currentFieldResultsMode()]);
    if (lastRangeDryRun?.part === part && lastRangeDryRun.key === key)
      return lastRangeDryRun.result;
    const { part: working, refusal } = previewRangeDeletion(part, ops);
    const result =
      refusal ??
      insertImageRefusal(working, {
        paragraphId: at.paragraphId,
        offset: at.offset,
        ...(bias ? { bias } : {}),
        ...(author ? { revision: { author, date: DRY_RUN_DATE } } : {}),
      });
    // The w:drawing probe (CT_Drawing, ECMA-376 Part 1 §17.3.3.9) returns
    // the index to the temporary story. Restore the selected text's entries
    // before the next command or selection query reads the published story.
    if (working.root !== part.root) carryIndexToHistoryRoot(working.root, part.root);
    lastRangeDryRun = { part, key, result };
    return result;
  }
  function refusesObjectResize(ops: readonly DrawingTreeDocOp[]) {
    return ops.some(
      (op) =>
        op.op === 'resizeDrawing' &&
        objectFrameLocks(deps.session, deps.editingMode(), op.drawingNodeId)?.resize
    );
  }
  /**
   * `ops` that keep the room of a turned inline picture in its `wp:effectExtent` (CT_EffectExtent,
   * ECMA-376 Part 1, 20.4.2.6), in a document whose compatibility mode gives the picture only its
   * extent on the line. Without that room the line would cut the picture.
   */
  function withTurnRoom(ops: readonly DrawingTreeDocOp[]): readonly DrawingTreeDocOp[] {
    const turns = ops.some((op) => op.op === 'transformDrawing' || op.op === 'resizeDrawing');
    if (!turns || turnedDrawingsApply(deps.session.currentPackage())) return ops;
    return ops.map((op) =>
      op.op === 'transformDrawing' || op.op === 'resizeDrawing' ? { ...op, turnRoom: 'effect' } : op
    );
  }
  function refuseViewing(): TreeApplyResult {
    return {
      committed: false,
      rejected: true,
      opCount: 0,
      reason: VIEWING_REFUSAL,
    };
  }

  return {
    ...createEmbeddedObjectOps({
      ...deps,
      historyGroup: deps.historyGroup ?? (() => undefined),
      inFieldScope: deps.inFieldScope ?? ((run) => run()),
    }),
    applyDrawingOps(requested) {
      const ops = withTurnRoom(requested);
      if (deps.editingMode() === 'view') return refuseViewing();
      if (refusesObjectResize(ops))
        return { committed: false, rejected: true, opCount: 0, reason: 'drawing-locked' };
      // Suggesting applies drawing geometry (size, position, wrap, crop, alt text) directly:
      // OOXML has no tracked form for a drawing's properties, so they are never proposals.
      const mark = deps.selectionMark();
      // Through `commit`, not `applyOps` alone: the commit tail is what publishes layout and
      // paint synchronously. Applied bare, the resize reached the screen through the
      // scheduler's timer task — after the host's `change` handlers had already read the
      // superseded geometry — so the selection overlay kept the drawing's old frame.
      let result: TreeApplyResult = { committed: false, rejected: true, opCount: 0 };
      // A diagram resize also rescales the diagram's saved drawing part, in the same unit.
      const first = ops.find((op) => 'drawingNodeId' in op);
      const part =
        first && 'drawingNodeId' in first
          ? (partOfNodeId(deps.session, first.drawingNodeId) ?? deps.session.part())
          : null;
      if (part && resizesDiagram(part, ops)) {
        deps.commit(() => {
          const outcome = deps.session.applyDrawingFrameOps(deps.storyScope(), ops);
          result = {
            committed: outcome.ok,
            rejected: !outcome.ok,
            opCount: outcome.ok ? ops.length : 0,
            ...(outcome.ok ? {} : { reason: outcome.detail ?? outcome.reason }),
          };
          return result;
        });
        return result;
      }
      deps.commit(() => {
        result = deps.applyOps(ops, mark, mark);
        return result;
      });
      return result;
    },

    applyImageProperties(input) {
      if (deps.editingMode() === 'view') {
        return { ok: false, reason: 'invalidArgs', detail: VIEWING_REFUSAL };
      }
      if (refusesObjectResize(input.ops))
        return { ok: false, reason: 'invalidArgs', detail: 'drawing-locked' };
      // Direct in suggesting too, for the same reason as `applyDrawingOps`.
      let result: ImageIntentResult = { ok: false, reason: 'invalidArgs' };
      deps.commit(() => {
        result = deps.session.applyImageProperties(deps.storyScope(), {
          ...input,
          ops: withTurnRoom(input.ops),
        });
        return {
          committed: result.ok,
          rejected: !result.ok,
          opCount: result.ok ? 1 : 0,
          ...(result.ok ? {} : { reason: result.detail ?? result.reason }),
        };
      });
      return result;
    },

    deleteImage(drawingNodeId) {
      if (deps.editingMode() === 'view') {
        return { ok: false, reason: 'invalidArgs', detail: VIEWING_REFUSAL };
      }
      // Suggesting PROPOSES the deletion instead of performing it: the drawing's model unit
      // goes into a `w:del` through the same tracked lane a struck word takes, so the page
      // keeps the picture (dimmed, outlined, change-barred) and the review queue offers one
      // Accept. Deleting it outright here would be a silent untracked edit in a mode whose
      // whole promise is that nothing changes without a reviewable proposal.
      const tracked = deps.editingMode() === 'suggest';
      const author = deps.author();
      if (tracked && (author === undefined || author === '')) {
        return { ok: false, reason: 'invalidArgs', detail: TRACKED_AUTHOR_REFUSAL };
      }
      let result: ImageIntentResult = { ok: false, reason: 'invalidArgs' };
      let end: ProposedGroupEnd | undefined;
      // A shape selected inside a group goes alone, and the group stays.
      const memberNodeId = deps.selectedMember?.(drawingNodeId) ?? undefined;
      // Deleting even one member changes the parent w:drawing (CT_Drawing,
      // ECMA-376 Part 1 §17.3.3.9). Check the room before the package edit.
      if (memberNodeId) {
        const gate = deps.collaborationGate?.(
          [{ op: 'deleteDrawing', drawingNodeId }],
          deps.storyScope()
        );
        if (gate) return { ok: false, reason: 'invalidArgs', detail: gate };
      }
      deps.commit(() => {
        const scope = deps.storyScope();
        if (tracked) {
          const revision = { author: author!, date: deps.trackedDate() };
          const proposal = memberNodeId
            ? proposeGroupMemberDeletion(
                deps.session,
                scope,
                { drawingNodeId, memberNodeId },
                {
                  revision,
                  actorId: deps.actorId(),
                  historyGroup: deps.historyGroup?.(),
                  gate: (ops) => deps.collaborationGate?.(ops, scope) ?? null,
                }
              )
            : 'last-member';
          if (proposal === 'last-member')
            result = deps.session.deleteImageTracked(scope, drawingNodeId, revision);
          else ({ result, end } = proposal);
        } else result = deps.session.deleteImage(scope, drawingNodeId, memberNodeId);
        return {
          committed: result.ok,
          rejected: !result.ok,
          opCount: result.ok ? 1 : 0,
          ...(result.ok ? {} : { reason: result.detail ?? result.reason }),
        };
      });
      if (end) deps.selectProposedGroup?.(end);
      return result;
    },

    insertImageRefusal(probe) {
      if (deps.editingMode() === 'view') return VIEWING_REFUSAL;
      const tracked = deps.editingMode() === 'suggest';
      const author = deps.author();
      if (tracked && !author) return TRACKED_AUTHOR_REFUSAL;
      const { replaceSelection, ...point } = probe;
      // With the entire plain body selected, a replacement leaves the
      // w:drawing (CT_Drawing, ECMA-376 Part 1 §17.3.3.9) in an empty
      // paragraph. Probe that paragraph without replaying the full edit.
      if (
        replaceSelection &&
        !tracked &&
        !deps.actorId() &&
        deps.selection &&
        deps.storyScope().kind === 'body'
      ) {
        const range = deps.selection();
        const part = deps.session.part();
        const whole =
          range.anchor.offset === 0 || range.head.offset === 0
            ? wholeBodyBlockRemoval(part, range)
            : null;
        if (whole) return scopedInsertImageRefusal(whole.remaining, whole.collapseTo);
        if (range.anchor.paragraphId !== range.head.paragraphId) {
          const order = storyParagraphOrder(deps.session, { kind: 'body' });
          const a = paragraphIndexIn(order, range.anchor.paragraphId);
          const b = paragraphIndexIn(order, range.head.paragraphId);
          // Keep the small local preview for short drags. A longer range
          // can amortize the one-time check of the immutable body.
          if (a >= 0 && b >= 0 && Math.abs(a - b) >= 32) {
            const [from, to] = a < b ? [range.anchor, range.head] : [range.head, range.anchor];
            const scoped = pictureRangeRefusal(
              part,
              from,
              to,
              Math.min(a, b),
              Math.max(a, b),
              deps.session.stylesRoot()
            );
            if (scoped !== undefined) return scoped;
            if (plainRangeAcceptsPicture(part, from, to)) return null;
          }
        }
      }
      const replacement = replaceSelection
        ? (deps.selectionReplacement?.(DRY_RUN_DATE) ?? null)
        : null;
      if (replacement) return rangeReplacementRefusal(replacement, tracked ? author! : undefined);
      const input = point;
      const part = partOfNodeId(deps.session, input.paragraphId);
      if (!part) return 'unknown-paragraph';
      const bias = deps.outsidePromptAt?.(input.paragraphId, input.offset) ? 'left' : undefined;
      // Parts are immutable, so the part, the point, the attribution, and the field-result mode
      // name the answer: a toolbar that asks on every render runs one dry run per change.
      const key = [
        input.paragraphId,
        input.offset,
        input.replaceDrawingNodeId ?? '',
        tracked ? author : '',
        bias ?? '',
        currentFieldResultsMode(),
      ].join('\u0000');
      if (lastDryRun?.part === part && lastDryRun.key === key) return lastDryRun.result;
      // The same bias and attribution as `insertImage`, so the dry run answers what it will.
      const result = scopedInsertImageRefusal(part, {
        ...input,
        ...(bias ? { bias } : {}),
        ...(tracked ? { revision: { author: author!, date: DRY_RUN_DATE } } : {}),
      });
      lastDryRun = { part, key, result };
      return result;
    },

    insertImage(input) {
      if (deps.editingMode() === 'view') {
        return Promise.resolve({ ok: false, reason: 'invalidArgs', detail: VIEWING_REFUSAL });
      }
      // Suggesting PROPOSES the picture: the inserted run goes into a `w:ins`, so the page
      // paints it with the insertion cues and the review queue offers one Accept.
      const tracked = deps.editingMode() === 'suggest';
      const author = deps.author();
      if (tracked && (author === undefined || author === '')) {
        return Promise.resolve({
          ok: false,
          reason: 'invalidArgs',
          detail: TRACKED_AUTHOR_REFUSAL,
        });
      }
      const actorId = deps.actorId();
      const date = deps.trackedDate();
      const { replaceSelection, ...insert } = input;
      const replacement = replaceSelection ? (deps.selectionReplacement?.(date) ?? null) : null;
      if (replacement?.refusal) {
        return Promise.resolve({ ok: false, reason: 'invalidArgs', detail: replacement.refusal });
      }
      if (replacement && replacement.ops.length > 0) {
        const gate = deps.collaborationGate?.(replacement.ops, deps.storyScope());
        if (gate) return Promise.resolve({ ok: false, reason: 'invalidArgs', detail: gate });
      }
      const target = replacement
        ? {
            ...insert,
            paragraphId: replacement.at.paragraphId,
            offset: replacement.at.offset,
            ...(replacement.ops.length > 0 ? { priorOps: replacement.ops } : {}),
          }
        : insert;
      // Undo returns the selection to where the insert started, and redo to where it lands.
      const finish = deps.beginSelectionHistory?.();
      const started = deps.selection?.();
      return deps.session
        .insertImage(deps.storyScope(), {
          ...target,
          ...(replacement?.bias ||
          (!replacement && deps.outsidePromptAt?.(target.paragraphId, target.offset))
            ? { bias: 'left' as const }
            : {}),
          decodePort: deps.decodePort(),
          ...(tracked ? { revision: { author: author!, date } } : {}),
          ...(actorId ? { actorId } : {}),
        })
        .then((result) => {
          try {
            if (result.ok && replacement) deps.clearCellSelection?.();
            if (result.ok && started) deps.afterInsert?.(result, target, started);
          } finally {
            finish?.();
          }
          return result;
        });
    },

    replaceImage(drawingNodeId, bytes, mime, options) {
      if (deps.editingMode() === 'view') {
        return Promise.resolve({ ok: false, reason: 'invalidArgs', detail: VIEWING_REFUSAL });
      }
      if (deps.editingMode() === 'suggest') {
        return Promise.resolve({
          ok: false,
          reason: 'invalidArgs',
          detail: SUGGESTING_IMAGE_REFUSAL,
        });
      }
      const actorId = deps.actorId();
      return deps.session.replaceImage(
        deps.storyScope(),
        drawingNodeId,
        bytes,
        mime,
        deps.decodePort(),
        {
          ...options,
          commitGuard: () => deps.editingMode() === 'edit' && options.commitGuard?.() !== false,
          ...(actorId ? { actorId } : {}),
        }
      );
    },
  };
}
