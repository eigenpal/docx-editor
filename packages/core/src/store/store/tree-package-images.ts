import { DIAGRAM_RESCALE_REFUSAL, stageDiagramRescale } from './tree-op-diagram-drawing.ts';
import {
  drawingAtomProjection,
  projectPackageDrawing,
} from '../package/drawing-atom-projection.ts';
// Package-wide image intents: insert, replace, delete, external embed (task 12).
//
// Each intent runs as one story transaction promoted to a package undo unit so media bytes,
// relationships, content types, and drawing XML commit or roll back together.
//
// EVERY intent here commits on the story store, so capture has to be armed on the PACKAGE
// store the same way `applyFragmentPaste` and `addPackageComment` do. `storyStore.transact`
// alone never entered `runObservedStoreTransaction`: an image insert moved the local document
// and produced no primitive journal at all, so a peer kept the old page with no error. The
// media bytes, the image relationship, the content-type override and the drawing all travel
// off the effects the primitives record inside this frame; `putBinary` carries a digest, and
// the session puts the payload in the shared blob map from the same journal.

import {
  packageTransactionPublished,
  runObservedStoreTransaction,
} from '../package/canonical-primitive-capture.ts';
import { runWithTransactionActor } from '../package/actor-scoped-ids.ts';
import { carryIndexToHistoryRoot, findNode } from '../package/ooxml-edit.ts';
import type { OoxmlPackage } from '../package/ooxml-package.ts';
import { isRunLevelMcAlternateContent } from '../package/drawing-projection.ts';
import {
  buildInlinePictureDrawing,
  fetchExternalImageBytes,
  pointsToEmu,
  validateEmbeddedImageForCommit,
  withEmbeddedImage,
  type ExternalImageFetchPort,
} from '../package/drawing-package-edit.ts';
import type { ImageDecodePort, SupportedImageMime } from '../package/image-resources.ts';
import type { OoxmlDrawingNode, OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { applyDrawingHyperlinkRel } from './drawing-hyperlink.ts';
import { imageMediaOf, withoutUnusedImageMedia } from './drawing-image-media.ts';
import { ensurePersistentHyperlinkRelationship } from './persistent-hyperlink.ts';
import { paragraphOffsetIndex } from './tree-op-segments.ts';
import { nodeAtPlace, nodePlaceOf, type NodePlace } from './node-place.ts';
import { parentOf } from './tree-op-nodes.ts';
import { isValidXmlMetadata } from './tree-op-drawing-kinds.ts';
import { readEmbeddedObjectMarkup } from '../package/embedded-object.ts';
import { insertionAuthor } from './tree-op-retraction.ts';
import type { DrawingTreeDocOp, RevisionAttributionInput, TreeDocOp } from './tree-op-types.ts';
import { applyTreeOp } from './tree-ops.ts';
import { drawingPlacementAt } from './emptied-control-owner.ts';
import { currentFieldResultsMode, withFieldResultsMode } from '../package/field-result-mode.ts';
import type { PackageTransactResult, StoryScope, TreePackageStore } from './tree-package-store.ts';
import { transactionStoryPart } from './tree-store.ts';
import type { TransactionContext, TreeDocumentStore, TreeStoryRef } from './tree-store.ts';

export interface InsertImageInput {
  /** Explicit left bias inserts before a leading prompt. */
  readonly bias?: 'left' | 'right';
  readonly paragraphId: string;
  readonly offset: number;
  readonly bytes: Uint8Array;
  readonly mime: SupportedImageMime;
  readonly widthPoints: number;
  readonly heightPoints: number;
  readonly decodePort: ImageDecodePort;
  readonly expectedPackageRevision: number;
  readonly commitGuard?: () => boolean;
  readonly title?: string;
  readonly description?: string;
  readonly hyperlink?: string;
  /** Present in suggesting mode: the inserted drawing's run goes into a `w:ins`. */
  readonly revision?: RevisionAttributionInput;
  /**
   * An inline drawing at `offset` that the picture replaces, in the same transaction. In
   * suggesting mode the drawing is proposed for deletion (`w:del`) and the picture goes in
   * after it; otherwise the drawing and its unused media go.
   */
  readonly replaceDrawingNodeId?: string;
  /** Story ops applied first in the same transaction: a replaced range's deletion. */
  readonly priorOps?: readonly TreeDocOp[];
  /**
   * Collaboration actor for the ids this insert mints — `wp:docPr/@id`, the image
   * relationship, and a hyperlink relationship when one is asked for.
   *
   * EXPLICIT, and not the ambient `runWithTransactionActor` binding, because this entry is
   * async: the mint runs after `await validateEmbeddedImageForCommit` and the ambient actor
   * is synchronous-only. A wrap around the call would compile, read as correct, and be gone
   * by the time the id is taken. Omitted (solo) keeps the standard dense `highest + 1` sequence.
   */
  readonly actorId?: string;
}

export interface ReplaceImageOptions {
  readonly expectedPackageRevision: number;
  readonly commitGuard?: () => boolean;
  /** Collaboration actor for the replacement's minted ids. See {@link InsertImageInput.actorId}. */
  readonly actorId?: string;
}

export type ImageIntentResult =
  | (Extract<PackageTransactResult, { ok: true }> & {
      readonly drawingNodeId?: string;
      readonly mediaPartName?: string;
    })
  | Extract<PackageTransactResult, { ok: false }>;

function imageIntentBlockedDuringComposition(
  store: TreePackageStore,
  storyStore: TreeDocumentStore
): ImageIntentResult | null {
  if (storyStore.compositionActive || store.compositionSessionOpen()) {
    return { ok: false, reason: 'invalidArgs', detail: 'ime-composition-active' };
  }
  return null;
}

/** The address of a link is not one that this engine writes (`authorableHyperlinkTarget`). */
const UNWRITABLE_LINK: ImageIntentResult = {
  ok: false,
  reason: 'invalidArgs',
  detail: 'invalid-hyperlink',
};

/** Checked before the relationship of a link, which a refused edit would leave behind. */
const UNWRITABLE_TEXT: ImageIntentResult = {
  ok: false,
  reason: 'invalidArgs',
  detail: 'invalid-drawing-value',
};

function drawingProjection(
  pkg: ReturnType<TreePackageStore['currentPackage']>,
  ownerPartName: string,
  drawingNodeId: string
) {
  const targetPart = pkg.parts.get(ownerPartName);
  if (!targetPart) return null;
  const drawing = findNode(targetPart, drawingNodeId);
  if (!drawing || drawing.kind !== 'drawing')
    return drawingAtomProjection(targetPart, drawingNodeId, pkg);
  return projectPackageDrawing(pkg, targetPart, drawing);
}

/** The images that the drawing atom `drawingNodeId` uses. Read them before an edit. */
function mediaOfDrawing(pkg: OoxmlPackage, owner: string, drawingNodeId: string) {
  const part = pkg.parts.get(owner);
  const drawing = part && findNode(part, drawingNodeId);
  return drawing ? imageMediaOf(pkg, owner, [drawing]) : [];
}

/** Options of a package drawing transaction. @internal */
export interface ImageTransactOptions {
  /** The package revision the edit was planned against. A different revision refuses it. */
  readonly expectedPackageRevision?: number;
  /** Runs before the commit. False refuses the edit, for example when the target moved. */
  readonly commitGuard?: () => boolean;
  /**
   * Collaboration actor handed to `storyStore.transact`, which binds it for the whole
   * synchronous `build` — so `withEmbeddedImage` and its relationship mint read the same
   * actor without an argument of their own.
   */
  readonly actorId?: string;
  /** The store history group token (a symbol) the unit is a frame of; omitted, its own step. */
  readonly historyGroup?: symbol;
}

/** `story` reads the story part as the ops applied so far have left it. */
type PackageImageBuild = (
  ctx: TransactionContext,
  ownerPartName: string,
  story: () => OoxmlPart
) => string | null;

/**
 * Commit one package edit and story op build as ONE package undo unit. `build` returns the new
 * drawing node id, or null to abort. Shared by the picture and chart lanes.
 */
export function transactPackageImage(
  store: TreePackageStore,
  scope: StoryScope,
  build: PackageImageBuild,
  options?: ImageTransactOptions
): ImageIntentResult {
  const resolved = store.resolveStory(scope);
  if (!resolved.ok) {
    return {
      ok: false,
      reason: resolved.reason,
      ...(resolved.detail ? { detail: resolved.detail } : {}),
    };
  }

  const blocked = imageIntentBlockedDuringComposition(store, resolved.store);
  if (blocked) return blocked;

  const { store: storyStore, story } = resolved;
  let place: NodePlace = [];
  const outcome = runObservedStoreTransaction(
    store,
    () =>
      commitPackageImage(store, storyStore, story, build, options, (drawingNodeId) => {
        place = nodePlaceOf(storyStore.part, drawingNodeId);
      }),
    (result) => packageTransactionPublished(result),
    options?.historyGroup
  );
  return withLiveDrawingId(outcome, store.currentPackage().parts.get(story.partName), place);
}

/**
 * The outcome with the id that the new drawing has in the live tree. A collaboration session
 * can rename the nodes of the commit before the commit returns.
 */
function withLiveDrawingId(
  outcome: ImageIntentResult,
  part: OoxmlPart | undefined,
  place: NodePlace
): ImageIntentResult {
  if (!outcome.ok || !outcome.drawingNodeId || !part) return outcome;
  if (findNode(part, outcome.drawingNodeId)) return outcome;
  const live = nodeAtPlace(place, (id) => findNode(part, id));
  return live ? { ...outcome, drawingNodeId: live.id } : outcome;
}

function commitPackageImage(
  store: TreePackageStore,
  storyStore: TreeDocumentStore,
  story: TreeStoryRef,
  build: PackageImageBuild,
  options: ImageTransactOptions | undefined,
  /** Runs before the publication, which can rename the new drawing. */
  created: (drawingNodeId: string) => void
): ImageIntentResult {
  const ownerPartName = story.partName;
  const beforePackage = store.currentPackage();
  const checkpoint = storyStore.checkpoint();
  // Start from the coordinator's truth; the promotion below installs the result as it stands.
  storyStore.graftPackage(() => store.currentPackage());
  let drawingNodeId: string | null = null;
  let staleEpoch = false;
  let commitBlocked = false;

  const result = storyStore.transact(
    (ctx) => {
      if (options?.commitGuard?.() === false) {
        commitBlocked = true;
        return;
      }
      if (
        options?.expectedPackageRevision !== undefined &&
        store.packageRevision !== options.expectedPackageRevision
      ) {
        staleEpoch = true;
        return;
      }
      const id = build(ctx, ownerPartName, () => transactionStoryPart(storyStore));
      if (id === null) {
        ctx.apply({ op: 'insertText', paragraphId: '\0task12-abort', offset: 0, text: 'x' });
        return;
      }
      drawingNodeId = id;
    },
    {
      story,
      // THE BINDING THAT REACHES THE MINT. `transact` wraps the whole synchronous build in
      // `runWithTransactionActor`, and the build is where `withEmbeddedImage` takes the
      // `wp:docPr` id. An ambient wrap at the async entry could not get here.
      ...(options?.actorId ? { actorId: options.actorId } : {}),
      ...(story.kind === 'headerFooter' || story.kind === 'notesPart'
        ? { minimumImpact: 'global' as const }
        : {}),
    }
  );

  if (commitBlocked) {
    return { ok: false, reason: 'invalidArgs', detail: 'stale drawing selection' };
  }
  if (staleEpoch) {
    return { ok: false, reason: 'invalidArgs', detail: 'stale-package-epoch' };
  }

  if (!result.ok) {
    return {
      ok: false,
      reason: result.reason,
      ...(result.detail ? { detail: result.detail } : {}),
    };
  }
  if (!result.change) return { ok: true, change: null };

  // A drawing, or an embedded object that a tracked replacement inserted as a run child.
  const createdDrawingId = result.change.created.find((id) => {
    const part = storyStore.part;
    const node = findNode(part, id);
    if (node?.kind === 'drawing') return true;
    return !!node && parentOf(part, id)?.kind === 'run' && !!readEmbeddedObjectMarkup(node);
  });
  if (createdDrawingId) drawingNodeId = createdDrawingId;
  if (drawingNodeId) created(drawingNodeId);

  const change = store.promoteGroupedStoryTransaction(
    beforePackage,
    storyStore,
    checkpoint,
    options?.historyGroup
  );

  return {
    ok: true,
    change,
    ...(drawingNodeId ? { drawingNodeId } : {}),
  };
}

export async function insertImage(
  store: TreePackageStore,
  scope: StoryScope,
  input: InsertImageInput
): Promise<ImageIntentResult> {
  const cx = pointsToEmu(input.widthPoints);
  const cy = pointsToEmu(input.heightPoints);
  if (cx === null || cy === null) {
    return { ok: false, reason: 'invalidArgs', detail: 'invalid-dimensions' };
  }

  const resolved = store.resolveStory(scope);
  if (!resolved.ok) {
    return {
      ok: false,
      reason: resolved.reason,
      ...(resolved.detail ? { detail: resolved.detail } : {}),
    };
  }
  const blocked = imageIntentBlockedDuringComposition(store, resolved.store);
  if (blocked) return blocked;

  const ownerPartName = resolved.story.partName;
  // The caller's field-result mode, taken before the await leaves it behind: field results
  // change the paragraph offsets the insert addresses (`w:fldChar`, Part 1, 17.16.18).
  const fieldResults = currentFieldResultsMode();
  const validated = await validateEmbeddedImageForCommit(input.decodePort, input.bytes, input.mime);
  if (!validated.ok) {
    return {
      ok: false,
      reason: 'invalidArgs',
      detail: 'invalid-image',
    };
  }
  const committedBytes = validated.bytes;

  const preflight = withEmbeddedImage(store.currentPackage(), ownerPartName, {
    bytes: committedBytes,
    mime: input.mime,
  });
  if (!preflight.ok) {
    return {
      ok: false,
      reason: 'invalidArgs',
      detail: preflight.reason === 'invalid-image' ? 'invalid-image' : preflight.reason,
    };
  }

  // The transaction below refuses an edit that became stale, so such an edit adds no relationship.
  const current =
    store.packageRevision === input.expectedPackageRevision && input.commitGuard?.() !== false;
  let hyperlinkRelationshipId: string | null = null;
  if (input.hyperlink && current) {
    const { hyperlink } = input;
    hyperlinkRelationshipId = runWithTransactionActor(input.actorId, () =>
      ensurePersistentHyperlinkRelationship(store, ownerPartName, hyperlink)
    );
    if (hyperlinkRelationshipId === null) return UNWRITABLE_LINK;
  }

  let createdMediaPart = preflight.partName;

  const outcome = withFieldResultsMode(fieldResults, () =>
    transactPackageImage(
      store,
      scope,
      (ctx, owner, story) => {
        let pkg = store.currentPackage();
        const embedded = withEmbeddedImage(pkg, owner, { bytes: committedBytes, mime: input.mime });
        if (!embedded.ok) return null;
        pkg = embedded.pkg;
        createdMediaPart = embedded.partName;

        if (!ctx.applyPackage(() => pkg)) return null;
        const before = story();
        // After the package write, which replaces the story's package wholesale.
        for (const op of input.priorOps ?? []) if (!ctx.apply(op)) return null;
        const replaced = input.replaceDrawingNodeId
          ? removeReplacedDrawing(ctx, store, owner, input.replaceDrawingNodeId, input)
          : null;
        if (input.replaceDrawingNodeId && !replaced) return null;

        const drawing = buildInlinePictureDrawing({
          docPrId: embedded.docPrId,
          relationshipId: embedded.relationshipId,
          extentEmu: { cx, cy },
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(hyperlinkRelationshipId ? { hyperlinkRelationshipId } : {}),
        });

        const { paragraphId } = input;
        const offset = replaced?.offset ?? input.offset;
        const { bias } = input;
        const placement = input.revision
          ? { offset, ...(bias ? { bias } : {}) }
          : drawingPlacementAt(before, story(), paragraphId, offset, bias);
        if (
          !ctx.apply({
            op: 'insertDrawing',
            paragraphId,
            ...placement,
            drawing: drawing as OoxmlDrawingNode,
            ...(input.revision ? { revision: input.revision } : {}),
          })
        ) {
          return null;
        }
        replaced?.cleanup();
        return drawing.id;
      },
      {
        expectedPackageRevision: input.expectedPackageRevision,
        ...(input.commitGuard ? { commitGuard: input.commitGuard } : {}),
        ...(input.actorId ? { actorId: input.actorId } : {}),
      }
    )
  );

  if (!outcome.ok) return outcome;
  if (!outcome.change) return { ok: true, change: null, mediaPartName: createdMediaPart };

  return {
    ...outcome,
    mediaPartName: createdMediaPart,
  };
}

export async function replaceImage(
  store: TreePackageStore,
  scope: StoryScope,
  drawingNodeId: string,
  bytes: Uint8Array,
  mime: SupportedImageMime,
  decodePort: ImageDecodePort,
  options: ReplaceImageOptions
): Promise<ImageIntentResult> {
  const resolved = store.resolveStory(scope);
  if (!resolved.ok) {
    return {
      ok: false,
      reason: resolved.reason,
      ...(resolved.detail ? { detail: resolved.detail } : {}),
    };
  }
  const blocked = imageIntentBlockedDuringComposition(store, resolved.store);
  if (blocked) return blocked;

  const ownerPartName = resolved.story.partName;

  const validated = await validateEmbeddedImageForCommit(decodePort, bytes, mime);
  if (!validated.ok) {
    return {
      ok: false,
      reason: 'invalidArgs',
      detail: 'invalid-image',
    };
  }
  const committedBytes = validated.bytes;

  const preflight = withEmbeddedImage(store.currentPackage(), ownerPartName, {
    bytes: committedBytes,
    mime,
  });
  if (!preflight.ok) {
    return {
      ok: false,
      reason: 'invalidArgs',
      detail: preflight.reason === 'invalid-image' ? 'invalid-image' : preflight.reason,
    };
  }

  return transactPackageImage(
    store,
    scope,
    (ctx, owner) => {
      const pkg = store.currentPackage();
      const projection = drawingProjection(pkg, ownerPartName, drawingNodeId);
      const picture = projection?.picture;
      if (!(picture?.embeddedRelationshipId ?? picture?.linkedRelationshipId)) return null;
      const previous = mediaOfDrawing(pkg, owner, drawingNodeId);

      let next = pkg;
      const embedded = withEmbeddedImage(next, owner, { bytes: committedBytes, mime });
      if (!embedded.ok) return null;
      next = embedded.pkg;
      if (!ctx.applyPackage(() => next)) return null;
      if (
        !ctx.apply({
          op: 'replaceDrawingResource',
          drawingNodeId,
          relationshipId: embedded.relationshipId,
        })
      ) {
        return null;
      }
      ctx.applyPackage((current) => withoutUnusedImageMedia(current, owner, previous));
      return drawingNodeId;
    },
    {
      expectedPackageRevision: options.expectedPackageRevision,
      ...(options.commitGuard ? { commitGuard: options.commitGuard } : {}),
      ...(options.actorId ? { actorId: options.actorId } : {}),
    }
  );
}

export function deleteImage(
  store: TreePackageStore,
  scope: StoryScope,
  drawingNodeId: string
): ImageIntentResult {
  const resolved = store.resolveStory(scope);
  if (!resolved.ok) {
    return {
      ok: false,
      reason: resolved.reason,
      ...(resolved.detail ? { detail: resolved.detail } : {}),
    };
  }
  const blocked = imageIntentBlockedDuringComposition(store, resolved.store);
  if (blocked) return blocked;

  const ownerPartName = resolved.story.partName;
  const pkg = store.currentPackage();
  if (!drawingProjection(pkg, ownerPartName, drawingNodeId))
    return { ok: false, reason: 'unknown-drawing' };
  const previous = mediaOfDrawing(pkg, ownerPartName, drawingNodeId);

  return transactPackageImage(store, scope, (ctx, owner) => {
    if (!ctx.apply({ op: 'deleteDrawing', drawingNodeId })) return null;
    ctx.applyPackage((current) => withoutUnusedImageMedia(current, owner, previous));
    return drawingNodeId;
  });
}

/** The nodes from the part root down to the node `id`, the node excluded. */
function ancestorsOf(part: OoxmlPart, id: string): OoxmlNode[] {
  const path: OoxmlNode[] = [];
  const walk = (node: OoxmlNode): boolean => {
    if (node.id === id) return true;
    if (node.kind === 'textValue') return false;
    path.push(node);
    for (const child of node.children) if (walk(child)) return true;
    path.pop();
    return false;
  };
  walk(part.root);
  return path;
}

/**
 * How a new picture replaces the inline drawing `drawingNodeId`: the op that removes it, or in
 * suggesting mode proposes its deletion (`w:del`, ECMA-376 Part 1, 17.13.5.14), and the offset
 * the picture goes in at. `op` is null for a drawing already proposed for deletion. Null when
 * the drawing is not at the insert point.
 */
export function replacedDrawingPlan(
  part: OoxmlPart,
  drawingNodeId: string,
  input: Pick<InsertImageInput, 'paragraphId' | 'offset' | 'revision'>
): { readonly op: TreeDocOp | null; readonly offset: number } | null {
  const located = locateDrawingModelUnit(part, drawingNodeId);
  if (!located) return null;
  if (located.paragraphId !== input.paragraphId || located.start !== input.offset) return null;
  // A drawing already proposed for deletion stays proposed; the picture goes in after it.
  if (located.alreadyDeleted) return { op: null, offset: located.end };
  if (!input.revision) return { op: { op: 'deleteDrawing', drawingNodeId }, offset: located.start };
  const { paragraphId, start, end } = located;
  // The author's own proposed insertion is taken back rather than struck: the drawing is
  // gone then, and the picture goes in where it was.
  const retracted = insertionAuthor(ancestorsOf(part, drawingNodeId)) === input.revision.author;
  return {
    op: { op: 'deleteText', paragraphId, start, end, revision: input.revision },
    offset: retracted ? start : end,
  };
}

let insertImageDryRuns = 0;
/** How many insert dry runs have run, for tests of the editor's cache. @internal */
export const insertImageDryRunCount = (): number => insertImageDryRuns;

/** Preview removal and insertion with a stand-in w:drawing (CT_Drawing, ECMA-376 Part 1 §17.3.3.9). */
export function insertImageRefusal(
  part: OoxmlPart,
  input: Pick<
    InsertImageInput,
    'paragraphId' | 'offset' | 'bias' | 'revision' | 'replaceDrawingNodeId'
  >
): string | null {
  const plan = input.replaceDrawingNodeId
    ? replacedDrawingPlan(part, input.replaceDrawingNodeId, input)
    : null;
  if (input.replaceDrawingNodeId && !plan) return 'replaced-drawing-not-at-insert-point';
  insertImageDryRuns += 1;
  // No whole-part validation: the dry run reads only whether the ops apply. The write validates.
  const options = { deferValidation: true } as const;
  let working = part;
  if (plan?.op) {
    const removed = applyTreeOp(working, plan.op, options);
    if (!removed.ok) return removed.reason;
    working = removed.part;
  }
  const drawing = buildInlinePictureDrawing({
    docPrId: 1,
    relationshipId: 'rId1',
    extentEmu: { cx: 12700, cy: 12700 },
  });
  const inserted = applyTreeOp(
    working,
    {
      op: 'insertDrawing',
      ...(input.bias ? { bias: input.bias } : {}),
      paragraphId: input.paragraphId,
      offset: plan?.offset ?? input.offset,
      drawing: drawing as OoxmlDrawingNode,
      ...(input.revision ? { revision: input.revision } : {}),
    },
    options
  );
  // The toolbar needs the answer, but the original story still needs its lookup index.
  const preview = inserted.ok ? inserted.part : working;
  if (preview.root !== part.root) carryIndexToHistoryRoot(preview.root, part.root);
  return inserted.ok ? null : inserted.reason;
}

/**
 * Remove the inline drawing a new picture replaces, inside the insert's transaction: delete it
 * with its unused media, or in suggesting mode propose its deletion. Answers the offset the
 * picture goes in at and the media cleanup to run after it, or null to refuse when the drawing
 * is not at the insert point.
 */
function removeReplacedDrawing(
  ctx: TransactionContext,
  store: TreePackageStore,
  owner: string,
  drawingNodeId: string,
  input: Pick<InsertImageInput, 'paragraphId' | 'offset' | 'revision'>
): { readonly offset: number; readonly cleanup: () => void } | null {
  const pkg = store.currentPackage();
  const part = pkg.parts.get(owner);
  const plan = part ? replacedDrawingPlan(part, drawingNodeId, input) : null;
  if (!plan) return null;
  if (plan.op === null) return { offset: plan.offset, cleanup: () => {} };
  if (input.revision) return ctx.apply(plan.op) ? { offset: plan.offset, cleanup: () => {} } : null;
  const previous = mediaOfDrawing(pkg, owner, drawingNodeId);
  if (!ctx.apply(plan.op)) return null;
  return {
    offset: plan.offset,
    cleanup: () => ctx.applyPackage((current) => withoutUnusedImageMedia(current, owner, previous)),
  };
}

/**
 * The drawing atom's model unit within its owning paragraph, from the SAME offset authority
 * the tracked ops strike by (`paragraphOffsetIndex`), so the proposal covers exactly the
 * unit `applyDeleteTracked` re-labels. Null when the target is not an addressable drawing
 * atom — unknown id, a node that is not a `w:drawing` or a run-level MC wrapper, or chrome
 * swallowed by a field atom (zero-length span). `alreadyDeleted` reports an enclosing
 * `w:del`/`w:moveFrom`, so the caller can answer a repeat proposal without writing one.
 */
function locateDrawingModelUnit(
  part: OoxmlPart,
  drawingNodeId: string
): {
  readonly paragraphId: string;
  readonly start: number;
  readonly end: number;
  readonly alreadyDeleted: boolean;
} | null {
  let found: {
    paragraphId: string;
    start: number;
    end: number;
    alreadyDeleted: boolean;
  } | null = null;
  const insideDeletion = (paragraph: OoxmlNode): boolean => {
    let seen = false;
    let deleted = false;
    const walk = (node: OoxmlNode, enclosed: boolean): void => {
      if (seen || node.kind === 'textValue') return;
      if (node.id === drawingNodeId) {
        seen = true;
        deleted = enclosed;
        return;
      }
      const next = enclosed || node.kind === 'revisionDelete' || node.kind === 'revisionMoveFrom';
      for (const child of node.children) walk(child, next);
    };
    walk(paragraph, false);
    return deleted;
  };
  const visit = (node: OoxmlNode): void => {
    if (found !== null || node.kind === 'textValue') return;
    if (node.kind === 'paragraph') {
      const span = paragraphOffsetIndex(node).spanOf(drawingNodeId);
      if (span !== null && span.end > span.start) {
        // Only a drawing atom may be struck through this lane: every run node has a span,
        // and a public caller handing a text node's id must be refused, not obeyed.
        const target = findNode(part, drawingNodeId);
        if (!target || (target.kind !== 'drawing' && !isRunLevelMcAlternateContent(target))) {
          return;
        }
        found = {
          paragraphId: node.id,
          start: span.start,
          end: span.end,
          alreadyDeleted: insideDeletion(node),
        };
      }
      // No descent past the paragraph: a nested paragraph only exists inside a textbox
      // story, which is not an editable lane and publishes no selectable drawing.
      return;
    }
    for (const child of node.children) visit(child);
  };
  visit(part.root);
  return found;
}

/**
 * Propose the deletion instead of performing it: the drawing's single model unit goes into
 * a `w:del`, exactly as a struck word does, so the page keeps the picture (dimmed, outlined)
 * and the review queue offers one Accept. Media and relationships stay untouched — the file
 * still shows the picture until someone accepts, and the one branch that removes the drawing
 * now (the author striking their OWN pending insertion) leaves the media part orphaned,
 * which is the same shape the accept lane produces and valid OPC.
 */
export function deleteImageTracked(
  store: TreePackageStore,
  scope: StoryScope,
  drawingNodeId: string,
  revision: RevisionAttributionInput
): ImageIntentResult {
  const resolved = store.resolveStory(scope);
  if (!resolved.ok) {
    return {
      ok: false,
      reason: resolved.reason,
      ...(resolved.detail ? { detail: resolved.detail } : {}),
    };
  }
  const blocked = imageIntentBlockedDuringComposition(store, resolved.store);
  if (blocked) return blocked;
  const part = store.currentPackage().parts.get(resolved.story.partName);
  if (!part) return { ok: false, reason: 'unknown-drawing' };
  const located = locateDrawingModelUnit(part, drawingNodeId);
  if (!located) return { ok: false, reason: 'unknown-drawing' };
  // Already proposed away: the strike stands, and there is nothing further to say. The
  // tracked apply would push the runs through unchanged, but the rebuilt wrapper still
  // committed a unit — so the dimmed (still selectable) picture took one Delete per press
  // into the undo stack, and the first Ctrl+Z visibly did nothing.
  if (located.alreadyDeleted) return { ok: true, change: null };
  return transactPackageImage(store, scope, (ctx) => {
    if (
      !ctx.apply({
        op: 'deleteText',
        paragraphId: located.paragraphId,
        start: located.start,
        end: located.end,
        revision,
      })
    ) {
      return null;
    }
    return drawingNodeId;
  });
}

export async function embedExternalImage(
  store: TreePackageStore,
  scope: StoryScope,
  drawingNodeId: string,
  url: string,
  port: ExternalImageFetchPort,
  signal: AbortSignal,
  decodePort: ImageDecodePort,
  actorId?: string
): Promise<ImageIntentResult> {
  const fetched = await fetchExternalImageBytes(port, url, signal, undefined, decodePort);
  if (!fetched.ok) {
    return {
      ok: false,
      reason: 'invalidArgs',
      detail: `${fetched.reason}${fetched.detail ? `:${fetched.detail}` : ''}`,
    };
  }

  // The actor travels the SAME way it does through `insertImage`: explicitly, past the two
  // awaits above. Nothing ambient survives `fetchExternalImageBytes`.
  return replaceImage(store, scope, drawingNodeId, fetched.bytes, fetched.mime, decodePort, {
    expectedPackageRevision: store.packageRevision,
    ...(actorId ? { actorId } : {}),
  });
}

export function setDrawingMetadataWithHyperlink(
  store: TreePackageStore,
  scope: StoryScope,
  drawingNodeId: string,
  title: string,
  description: string,
  hyperlink: string | null
): ImageIntentResult {
  const resolved = store.resolveStory(scope);
  if (!resolved.ok) {
    return {
      ok: false,
      reason: resolved.reason,
      ...(resolved.detail ? { detail: resolved.detail } : {}),
    };
  }
  const blocked = imageIntentBlockedDuringComposition(store, resolved.store);
  if (blocked) return blocked;

  if (!isValidXmlMetadata(title) || !isValidXmlMetadata(description)) return UNWRITABLE_TEXT;
  const relationshipId =
    hyperlink === null
      ? null
      : ensurePersistentHyperlinkRelationship(store, resolved.story.partName, hyperlink);
  if (hyperlink !== null && relationshipId === null) return UNWRITABLE_LINK;

  return transactPackageImage(store, scope, (ctx, owner) => {
    if (
      !ctx.apply({
        op: 'setDrawingMetadata',
        drawingNodeId,
        title,
        description,
        ...(hyperlink === null ? { hyperlink: null } : {}),
      })
    ) {
      return null;
    }

    return applyDrawingHyperlinkRel(ctx, owner, drawingNodeId, relationshipId)
      ? drawingNodeId
      : null;
  });
}

export interface ApplyImagePropertiesInput {
  readonly drawingNodeId: string;
  readonly ops: readonly DrawingTreeDocOp[];
  readonly hyperlink: string | null;
}

/**
 * Image properties and the link of a drawing as one undo step. The relationship of the link is
 * not part of that step (see `persistent-hyperlink.ts`).
 */
export function applyImagePropertiesIntent(
  store: TreePackageStore,
  scope: StoryScope,
  input: ApplyImagePropertiesInput
): ImageIntentResult {
  const resolved = store.resolveStory(scope);
  if (!resolved.ok) {
    return {
      ok: false,
      reason: resolved.reason,
      ...(resolved.detail ? { detail: resolved.detail } : {}),
    };
  }
  const blocked = imageIntentBlockedDuringComposition(store, resolved.store);
  if (blocked) return blocked;

  for (const op of input.ops) {
    if (op.op !== 'setDrawingMetadata') continue;
    if (!isValidXmlMetadata(op.title) || !isValidXmlMetadata(op.description)) {
      return UNWRITABLE_TEXT;
    }
  }
  const relationshipId =
    input.hyperlink === null
      ? null
      : ensurePersistentHyperlinkRelationship(store, resolved.story.partName, input.hyperlink);
  if (input.hyperlink !== null && relationshipId === null) return UNWRITABLE_LINK;

  let rescaleRefused = false;
  const outcome = transactPackageImage(store, scope, (ctx, owner) => {
    for (const op of input.ops) {
      // A diagram resize also rescales the diagram's saved drawing part.
      if (!stageDiagramRescale(ctx, owner, op)) {
        rescaleRefused = true;
        return null;
      }
      if (!ctx.apply(op)) return null;
    }

    return applyDrawingHyperlinkRel(ctx, owner, input.drawingNodeId, relationshipId)
      ? input.drawingNodeId
      : null;
  });
  if (!rescaleRefused) return outcome;
  return { ok: false, reason: 'invalidArgs', detail: DIAGRAM_RESCALE_REFUSAL };
}

export type { ExternalImageFetchPort };
