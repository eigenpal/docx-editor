// Embedded object and picture replacement as one package undo unit (issue 2249).
//
// In place, a replacement adds a new preview image part and a new Embedded Object part (ECMA-376
// Part 1, 15.2.14 and 15.2.10), points the object's markup at them, and drops the old parts that
// nothing references any more. Node ids stay, so collaboration receives attribute changes.
//
// Tracked, a replacement is a deletion of the old run and an insertion of a new one (`w:del`,
// `CT_RunTrackChange`, Part 1, 17.13.5.14; `w:ins`, Part 1, 17.13.5.18). The old parts stay:
// rejecting the insertion brings the old object back. Accepting it leaves the old parts
// unreferenced, which is valid.
//
// Both commit on the story store inside `transactPackageImage`, so capture records the binary
// parts, content types, relationships, and markup, and peers receive them in one journal.

import { findNode, replaceNode } from '../package/ooxml-edit.ts';
import { withPart, type OoxmlPackage } from '../package/ooxml-package.ts';
import {
  freshEmbeddedObjectIds,
  holdsOriginalSize,
  readEmbeddedObjectMarkup,
  rewriteEmbeddedObjectMarkup,
  type EmbeddedObjectMarkup,
} from '../package/embedded-object.ts';
import {
  embeddedObjectParts,
  relationshipTargets,
  takesEmbeddedObjectData,
  withEmbeddedObjectData,
  withoutOrphanedObjectParts,
} from '../package/embedded-object-package.ts';
import { withEmbeddedImage } from '../package/drawing-package-edit.ts';
import type { SupportedImageMime } from '../package/image-resources.ts';
import { RELATIONSHIPS_NAMESPACE_URI } from '../package/ooxml-shared.ts';
import {
  DRAWINGML_MAIN_NAMESPACE_URI,
  WP_NAMESPACE_URI,
  type OoxmlAttribute,
  type OoxmlDrawingNode,
  type OoxmlElement,
  type OoxmlGenericElementNode,
  type OoxmlNode,
  type OoxmlParagraphNode,
  type OoxmlPart,
  type OoxmlRunPropertiesNode,
} from '../package/ooxml-tree.ts';
import { atomicFieldSpansOf } from '../package/field-nodes.ts';
import { currentFieldResultsMode } from '../package/field-result-mode.ts';
import {
  contentControlAncestorsOf,
  contentControlValueTypeOf,
  effectiveContentLockAt,
  isBoundAt,
  paragraphContainingNode,
  parentOf,
} from './tree-op-nodes.ts';
import { paragraphOffsetIndex } from './tree-op-segments.ts';
import type { RevisionAttributionInput, TreeDocOp } from './tree-op-types.ts';
import { applyTreeOp } from './tree-ops.ts';
import {
  transactPackageImage,
  type ImageIntentResult,
  type ImageTransactOptions,
} from './tree-package-images.ts';
import {
  copyRelationshipsResolve,
  objectRelationshipsResolve,
  relationshipIdsOf,
} from './tree-package-gates.ts';
import { cachedSwapAnswer, crowdedParagraph, swapScopeOf } from './tracked-swap-scope.ts';
import { carriedFieldDepth, inComplexField } from './cross-paragraph-field.ts';
import { insertAnchorOf } from './tree-op-embedded-object.ts';
import type { StoryScope, TreePackageStore } from './tree-package-store.ts';
import type { TransactionContext } from './tree-store.ts';

/**
 * A validated replacement of one embedded object. The preview bytes passed the decode gate.
 * @internal
 */
export interface EmbeddedObjectReplacement {
  /** The node id of the object's `w:object`, `w:pict`, or run-level `mc:AlternateContent`. */
  readonly drawingNodeId: string;
  /** The new preview picture. */
  readonly preview: { readonly bytes: Uint8Array; readonly mime: SupportedImageMime };
  /** The new data part, of the old part's storage: a compound file or a ZIP package. */
  readonly data: Uint8Array;
  /** The new `ProgID`. Omitted keeps the current one. */
  readonly progId?: string;
  /** The new displayed width in points, 0.05 to 1584. Omitted keeps the displayed size. */
  readonly widthPoints?: number;
  /** The new displayed height in points, 0.05 to 1584. Omitted keeps the displayed size. */
  readonly heightPoints?: number;
  /** The new original width (`w:dxaOrig`) in points, 0.05 to 1584. Omitted keeps it. */
  readonly originalWidthPoints?: number;
  /** The new original height (`w:dyaOrig`) in points, 0.05 to 1584. Omitted keeps it. */
  readonly originalHeightPoints?: number;
  /** Present in suggesting mode: the old run goes into a `w:del` and the new one into a `w:ins`. */
  readonly revision?: RevisionAttributionInput;
}

/** A validated tracked replacement of one picture's bytes. @internal */
export interface TrackedPictureReplacement {
  /** The node id of the picture's `w:drawing`. */
  readonly drawingNodeId: string;
  /** The new picture bytes, which passed the decode gate. */
  readonly bytes: Uint8Array;
  /** The type of `bytes`. */
  readonly mime: SupportedImageMime;
  /** The author and date of the tracked deletion and insertion. */
  readonly revision: RevisionAttributionInput;
}

/** The embedded object lanes of a package store. @internal */
export interface EmbeddedObjectLanes {
  /** Replace an object's preview and data, in place or, with `revision`, as a tracked swap. */
  replace(
    scope: StoryScope,
    input: EmbeddedObjectReplacement,
    options?: ImageTransactOptions
  ): ImageIntentResult;
  /** Propose new bytes for a picture as a tracked deletion and insertion. */
  replacePictureTracked(
    scope: StoryScope,
    input: TrackedPictureReplacement,
    options?: ImageTransactOptions
  ): ImageIntentResult;
}

/** The embedded object lanes over `store`. */
export const embeddedObjectLanesFor = (store: TreePackageStore): EmbeddedObjectLanes => ({
  replace: (scope, input, options) => replaceEmbeddedObject(store, scope, input, options),
  replacePictureTracked: (scope, input, options) =>
    replacePictureTracked(store, scope, input, options),
});

const refused = (detail: string): ImageIntentResult => ({
  ok: false,
  reason: 'invalidArgs',
  detail,
});

/**
 * Why a content control around `nodeId` refuses a replacement: `locked` inside a control that
 * locks its content (`contentLocked`, `sdtContentLocked`, `CT_Lock`, Part 1, 17.5.2.23), `bound`
 * inside a control bound to data (`w:dataBinding`, 17.5.2.6), whose content the data owns, and,
 * for a tracked swap, `picture-control` inside a picture control (`w:picture`, Part 1,
 * 17.5.2.24), which holds one picture and so no deleted and inserted pair. Null otherwise.
 */
export function contentControlRefusal(
  part: OoxmlPart,
  nodeId: string,
  tracked: boolean
): 'locked' | 'bound' | 'picture-control' | null {
  if (effectiveContentLockAt(part, nodeId).content) return 'locked';
  if (isBoundAt(part, nodeId)) return 'bound';
  const controls = tracked ? contentControlAncestorsOf(part, nodeId) : [];
  return controls.some((c) => contentControlValueTypeOf(c) === 'picture')
    ? 'picture-control'
    : null;
}

/** Stand-in values that let a check run the rewrite without a package. */
const REWRITE_PROBE = {
  previewRelationshipId: 'probe-preview',
  dataRelationshipId: 'probe-data',
  widthPoints: 1,
  heightPoints: 1,
} as const;

/**
 * Why `markup` cannot be replaced, or null. With `owner`, the name of the part that holds the
 * object, it also refuses a part that cannot take a new data part, and markup too large or
 * too deep to rewrite, so a check agrees with the write.
 */
export function embeddedObjectReplaceRefusal(
  markup: EmbeddedObjectMarkup | null,
  owner?: string
): string | null {
  if (!markup) return 'embedded-object-not-found';
  if (markup.type === 'link') return 'embedded-object-linked';
  const { previewRelationshipId: preview, dataRelationshipId: data } = markup;
  if (preview === null || data === null || preview === data) return 'embedded-object-unsupported';
  if (owner === undefined) return null;
  if (!takesEmbeddedObjectData(owner)) return 'embedded-object-owner-unsupported';
  if (!rewriteEmbeddedObjectMarkup(markup, REWRITE_PROBE)) return 'embedded-object-too-large';
  return null;
}

/**
 * Why a tracked copy of `markup` cannot be written in `owner`, or null. The copy keeps every
 * relationship other than the preview and data ones, so each must resolve to an internal part
 * (`embedded-object-unresolved`), as the write's own check requires.
 */
export function trackedCopyRefusal(
  pkg: OoxmlPackage,
  owner: string,
  markup: EmbeddedObjectMarkup
): string | null {
  const copy = rewriteEmbeddedObjectMarkup(markup, REWRITE_PROBE);
  if (!copy) return 'embedded-object-too-large';
  const fresh = [REWRITE_PROBE.previewRelationshipId, REWRITE_PROBE.dataRelationshipId];
  return copyRelationshipsResolve(pkg, owner, copy, fresh) ? null : 'embedded-object-unresolved';
}

function ownerPartOf(store: TreePackageStore, scope: StoryScope): OoxmlPart | string {
  const resolved = store.resolveStory(scope);
  if (!resolved.ok) return resolved.detail ?? resolved.reason;
  if (resolved.store.compositionActive || store.compositionSessionOpen())
    return 'ime-composition-active';
  return store.currentPackage().parts.get(resolved.story.partName) ?? 'unknown-part';
}

/**
 * Whether `nodeId` lies in the cached result of a field that is one atomic unit of text
 * (`w:fldChar`, `CT_FldChar`, Part 1, 17.16.18; `w:fldSimple`, 17.16.19). The field owns
 * that result, so no edit can put a new run between its separator and its end.
 */
function inAtomicFieldResult(paragraph: OoxmlParagraphNode, nodeId: string): boolean {
  const order = new Map<string, number>();
  const walk = (node: OoxmlNode, depth: number): void => {
    if (depth > 64) return;
    order.set(node.id, order.size);
    if (node.kind !== 'textValue') for (const child of node.children) walk(child, depth + 1);
  };
  walk(paragraph, 0);
  const at = order.get(nodeId) ?? -1;
  return atomicFieldSpansOf(paragraph).some((field) => {
    const begin = order.get(field.node.id) ?? -1;
    const last = field.kind === 'complex' ? field.removeNodeIds.at(-1) : undefined;
    const end = last !== undefined ? (order.get(last) ?? -1) : begin + subtreeSize(field.node);
    return at > begin && at < end;
  });
}

/** `field-result-unsupported` when `nodeId` lies in an atomic field result, or null. */
function fieldResultRefusal(part: OoxmlPart, nodeId: string): 'field-result-unsupported' | null {
  const paragraph = paragraphContainingNode(part, nodeId);
  return paragraph && inFieldResult(part, paragraph, nodeId) ? 'field-result-unsupported' : null;
}

/**
 * Whether `nodeId` is in a field: an atomic field result (also a `w:fldSimple`, Part 1,
 * 17.16.19), or the instruction or the result of a complex field in any field-result mode,
 * also across paragraphs.
 */
function inFieldResult(part: OoxmlPart, paragraph: OoxmlParagraphNode, nodeId: string): boolean {
  return inAtomicFieldResult(paragraph, nodeId) || inComplexField(part, paragraph, nodeId);
}

function subtreeSize(node: OoxmlNode, depth = 0): number {
  if (node.kind === 'textValue' || depth > 64) return 1;
  return node.children.reduce((sum, child) => sum + subtreeSize(child, depth + 1), 1);
}

/**
 * The run unit of `nodeId` in its paragraph, and whether the author's own insertion holds it.
 * Null when the node has no one-character unit of its own, lies in an atomic field result, or
 * is already a tracked deletion.
 */
export function unitOf(part: OoxmlPart, nodeId: string, author: string) {
  const paragraph = paragraphContainingNode(part, nodeId);
  const span = paragraph ? paragraphOffsetIndex(paragraph).spanOf(nodeId) : null;
  if (!paragraph || !span || span.end - span.start !== 1) return null;
  if (inFieldResult(part, paragraph, nodeId)) return null;
  const anchor = insertAnchorOf(part, nodeId);
  const anchorSpan = anchor ? paragraphOffsetIndex(paragraph).spanOf(anchor) : null;
  if (!anchor || !anchorSpan) return null;
  const anchorStart = anchorSpan.start;
  const anchorEnd = anchorSpan.end;
  let ownInsertion = false;
  let othersInsertion = false;
  let runProperties: OoxmlRunPropertiesNode | undefined;
  for (let at = parentOf(part, nodeId); at && at.id !== paragraph.id; at = parentOf(part, at.id)) {
    if (at.kind === 'run' && !runProperties)
      runProperties = at.children.find(
        (c): c is OoxmlRunPropertiesNode => c.kind === 'runProperties'
      );
    if (at.kind === 'revisionInsert') {
      const own = at.attributes.some((a) => a.localName === 'author' && a.value === author);
      ownInsertion ||= own;
      othersInsertion ||= !own;
    }
    if (at.kind === 'revisionDelete' || at.kind === 'revisionMoveFrom') return null;
  }
  return {
    paragraphId: paragraph.id,
    start: span.start,
    end: span.end,
    nodeId,
    anchor,
    anchorStart,
    anchorEnd,
    ownInsertion,
    othersInsertion,
    runProperties,
  };
}

/**
 * The ops that propose `fresh` in place of the unit at `unit`. The old run is struck, then the
 * new run, with the old run's `w:rPr` (Part 1, 17.3.2.28), goes in a `w:ins` right after the run
 * or tracked change that now holds the old object: its `w:del`. The insert is pinned to that
 * node's container (a hyperlink, a content control, or the paragraph), so it never follows
 * struck text into the next container. The saved order is the old run's `w:del`, then the new
 * run's `w:ins`.
 *
 * The author's own pending insertion (`w:ins`, 17.13.5.18) loses the old object outright, and
 * the copy takes its place in that insertion: at the old object's offset when the insertion
 * holds content before it, or right after the object when it holds content after it. Both
 * points are inside the insertion, so the copy joins it. An insertion that holds only the old
 * object takes the copy right after it, in the same container.
 */
function swapOps(
  unit: NonNullable<ReturnType<typeof unitOf>>,
  fresh: OoxmlDrawingNode | OoxmlGenericElementNode,
  revision: RevisionAttributionInput
): readonly [TreeDocOp, TreeDocOp] {
  const { paragraphId, start, end } = unit;
  const props = unit.runProperties ? { runProperties: unit.runProperties } : {};
  const make = (at: { offset: number; afterNodeId?: string }): TreeDocOp => {
    const placed = { paragraphId, ...at, revision, ...props };
    return fresh.kind === 'drawing'
      ? { op: 'insertDrawing', drawing: fresh, ...placed }
      : { op: 'insertEmbeddedObject', object: fresh, ...placed };
  };
  const remove = (shift: number): TreeDocOp => ({
    op: 'deleteText',
    paragraphId,
    start: start + shift,
    end: end + shift,
    revision,
  });
  // Inside another author's pending insertion with content after the object, the anchor (that
  // insertion) ends later: the copy goes in at the object's end, inside that insertion.
  if (!unit.ownInsertion && unit.othersInsertion && end < unit.anchorEnd)
    return [remove(0), make({ offset: end })];
  if (!unit.ownInsertion) return [remove(0), make({ offset: end, afterNodeId: unit.nodeId })];
  if (start > unit.anchorStart) return [make({ offset: start }), remove(1)];
  if (end < unit.anchorEnd) return [make({ offset: end }), remove(0)];
  return [make({ offset: unit.anchorEnd, afterNodeId: unit.anchor }), remove(0)];
}

/** Drop the relationships `ids` of `owner`, and their parts, once nothing references them. */
function dropUnreferenced(ctx: TransactionContext, owner: string, ids: readonly string[]): void {
  ctx.applyPackage((pkg) =>
    withoutOrphanedObjectParts(pkg, owner, relationshipTargets(pkg, owner, ids))
  );
}

function proposeSwap(
  ctx: TransactionContext,
  owner: string,
  unit: NonNullable<ReturnType<typeof unitOf>>,
  fresh: OoxmlDrawingNode | OoxmlGenericElementNode,
  revision: RevisionAttributionInput
): boolean {
  const ops = swapOps(unit, fresh, revision);
  const insert = ops.find((op) => op.op !== 'deleteText')!;
  // The same back-up check as the public op path: every relationship of the copy resolves.
  return objectRelationshipsResolve(ctx, owner, insert) && ctx.apply(ops[0]) && ctx.apply(ops[1]);
}

/**
 * Why a tracked swap of the object or picture `nodeId` would be refused, or null: the dry run
 * applies the same two ops, with the current markup standing in for the copy, so it answers
 * what the write will. It runs on the paragraph's scoped part (`tracked-swap-scope.ts`), and
 * the answer is cached per paragraph node, author, and field-result mode.
 */
export function trackedSwapRefusal(part: OoxmlPart, nodeId: string, author: string): string | null {
  const paragraph = paragraphContainingNode(part, nodeId);
  // Each check below reads the whole paragraph: a crowded one would make a listing quadratic,
  // so the cached count comes first.
  if (paragraph && crowdedParagraph(paragraph as OoxmlElement)) return 'tracked-swap-crowded';
  // A field result can cross paragraphs, so it is read on the whole part, before the scope.
  if (paragraph) fieldWalks += 1;
  if (paragraph && inComplexField(part, paragraph, nodeId)) return 'field-result-unsupported';
  // A field that an earlier paragraph opens is outside the scope, and an edit inside this
  // paragraph can still meet it (a `w:fldSimple` becomes a complex field), so the whole part
  // answers. Such fields are rare.
  if (paragraph && carriedFieldDepth(part, paragraph.id) > 0)
    return swapRefusalOf(part, nodeId, author);
  const scope = paragraph ? swapScopeOf(part, paragraph) : null;
  if (!scope) return swapRefusalOf(part, nodeId, author);
  const key = `${nodeId}\u0000${author}\u0000${currentFieldResultsMode()}`;
  return cachedSwapAnswer(scope, key, () => swapRefusalOf(scope.part, nodeId, author));
}

/** The same dry run on the whole part, without the scope or the cache. For tests. @internal */
export const fullSwapRefusal = (part: OoxmlPart, nodeId: string, author: string) =>
  swapRefusalOf(part, nodeId, author);

let fieldWalks = 0;
/** How many paragraph walks for a field result have run, for tests of the cost. @internal */
export const trackedSwapFieldWalkCount = (): number => fieldWalks;

let swapDryRuns = 0;
/** How many tracked swap dry runs have run, for tests of the cache. @internal */
export const trackedSwapDryRunCount = (): number => swapDryRuns;

function swapRefusalOf(part: OoxmlPart, nodeId: string, author: string): string | null {
  swapDryRuns += 1;
  const field = fieldResultRefusal(part, nodeId);
  if (field) return field;
  const unit = unitOf(part, nodeId, author);
  const node = findNode(part, nodeId);
  if (!unit || !node || node.kind === 'textValue') return 'embedded-object-untracked';
  const fresh = node as OoxmlDrawingNode | OoxmlGenericElementNode;
  const revision = { author, date: '2000-01-01T00:00:00Z' };
  const [first, second] = swapOps(unit, fresh, revision);
  // No whole-part validation: the dry run reads only whether the ops apply. The write validates.
  const options = { deferValidation: true } as const;
  const applied = applyTreeOp(part, first, options);
  if (!applied.ok) return applied.reason;
  const done = applyTreeOp(applied.part, second, options);
  return done.ok ? null : done.reason;
}

/** A side the markup can hold: one twip (`w:dxaOrig`, 17.3.3.19) to 22 inches, in points. */
const validSide = (value: number | undefined) =>
  value === undefined || (Number.isFinite(value) && value >= 0.05 && value <= 1584);

function sizeOf(input: EmbeddedObjectReplacement, markup: EmbeddedObjectMarkup) {
  const width = input.widthPoints ?? markup.widthPoints;
  const height = input.heightPoints ?? markup.heightPoints;
  return width !== null && height !== null ? { width, height } : null;
}

/** Replace an embedded object's preview and data, in place or as a tracked swap. */
export function replaceEmbeddedObject(
  store: TreePackageStore,
  scope: StoryScope,
  input: EmbeddedObjectReplacement,
  options?: ImageTransactOptions
): ImageIntentResult {
  const part = ownerPartOf(store, scope);
  if (typeof part === 'string') return refused(part);
  const node = findNode(part, input.drawingNodeId);
  const markup = node ? readEmbeddedObjectMarkup(node) : null;
  // Data behind an external relationship is a linked object, whatever `Type` says.
  const linked =
    markup && embeddedObjectParts(store.currentPackage(), part.name, markup).external
      ? 'embedded-object-linked'
      : null;
  const refusal =
    embeddedObjectReplaceRefusal(markup, part.name) ??
    linked ??
    contentControlRefusal(part, input.drawingNodeId, !!input.revision);
  if (refusal) return refused(refusal);
  const sides = [
    input.widthPoints,
    input.heightPoints,
    input.originalWidthPoints,
    input.originalHeightPoints,
  ];
  if (!sides.every(validSide)) return refused('invalid-dimensions');
  const copy = input.revision
    ? trackedCopyRefusal(store.currentPackage(), part.name, markup!)
    : null;
  if (copy) return refused(copy);
  const size = sizeOf(input, markup!);
  if (!size) return refused('embedded-object-size-unknown');
  if (input.originalWidthPoints !== undefined && !holdsOriginalSize(markup!.node))
    return refused('embedded-object-no-original-size');
  const revision = input.revision;
  const unit = revision ? unitOf(part, input.drawingNodeId, revision.author) : null;
  if (revision && !unit)
    return refused(fieldResultRefusal(part, input.drawingNodeId) ?? 'embedded-object-untracked');
  let failure: string | null = null;
  const outcome = transactPackageImage(
    store,
    scope,
    (ctx, owner) => {
      let fresh: OoxmlElement | null = null;
      ctx.applyPackage((pkg) => {
        const current = findNode(pkg.parts.get(owner)!, input.drawingNodeId);
        const now = current ? readEmbeddedObjectMarkup(current) : null;
        if (embeddedObjectReplaceRefusal(now)) return pkg;
        const before = embeddedObjectParts(pkg, owner, now!);
        if (before.external) return ((failure = 'embedded-object-linked'), pkg);
        const image = withEmbeddedImage(pkg, owner, input.preview);
        if (!image.ok) return ((failure = 'invalid-image'), pkg);
        const data = withEmbeddedObjectData(image.pkg, owner, input.data, before);
        if (!data.ok) return ((failure = data.detail), pkg);
        const rewritten = rewriteEmbeddedObjectMarkup(now!, {
          previewRelationshipId: image.relationshipId,
          dataRelationshipId: data.relationshipId,
          ...(input.progId !== undefined ? { progId: input.progId } : {}),
          widthPoints: size.width,
          heightPoints: size.height,
          ...(input.originalWidthPoints !== undefined && input.originalHeightPoints !== undefined
            ? {
                original: { width: input.originalWidthPoints, height: input.originalHeightPoints },
              }
            : {}),
          ...(revision
            ? {
                fresh: {
                  ...freshEmbeddedObjectIds([...pkg.parts.values()].map((p) => p.root)),
                  docPrId: image.docPrId,
                },
              }
            : {}),
        });
        if (!rewritten) return pkg;
        if (revision) {
          fresh = rewritten;
          return data.pkg;
        }
        const replaced = replaceNode(data.pkg.parts.get(owner)!, current!.id, rewritten, {
          deferValidation: true,
        });
        if (!replaced.ok) return pkg;
        fresh = rewritten;
        // Every relationship the rewrite dropped: each branch's old preview and data, and a
        // dropped SVG preview. Resolved before the rewrite dropped their use.
        const kept = relationshipIdsOf(rewritten);
        const dropped = [...relationshipIdsOf(now!.node)].filter((id) => !kept.has(id));
        const previous = relationshipTargets(pkg, owner, dropped);
        return withoutOrphanedObjectParts(withPart(data.pkg, replaced.part), owner, previous);
      });
      if (!fresh) return null;
      if (!revision) return input.drawingNodeId;
      if (!proposeSwap(ctx, owner, unit!, fresh as OoxmlGenericElementNode, revision)) return null;
      // Replacing the author's own pending insertion removes it outright: drop its parts too.
      if (unit!.ownInsertion) dropUnreferenced(ctx, owner, [...relationshipIdsOf(markup!.node)]);
      return input.drawingNodeId;
    },
    options
  );
  return !outcome.ok && failure ? refused(failure) : outcome;
}

function blipsOf(node: OoxmlNode, found: OoxmlElement[], depth = 0): void {
  if (node.kind === 'textValue' || depth > 48 || found.length > 1) return;
  if (node.namespaceUri === DRAWINGML_MAIN_NAMESPACE_URI && node.localName === 'blip')
    found.push(node);
  for (const child of node.children) blipsOf(child, found, depth + 1);
}

function embedOf(blip: OoxmlElement): string | undefined {
  return blip.attributes.find(
    (a) => a.namespaceUri === RELATIONSHIPS_NAMESPACE_URI && a.localName === 'embed'
  )?.value;
}

function holdsSvgBlip(node: OoxmlNode, depth = 0): boolean {
  if (node.kind === 'textValue' || depth > 8) return false;
  return node.localName === 'svgBlip' || node.children.some((c) => holdsSvgBlip(c, depth + 1));
}

/**
 * A copy of `node` with relationship `from` renamed `to` and its `wp:docPr` id replaced. A
 * blip extension (`a:ext`) that carries an SVG version of the old picture is left out, so the
 * copy shows the new bytes.
 */
function picturePointedAt(node: OoxmlNode, from: string, to: string, docPrId: number): OoxmlNode {
  if (node.kind === 'textValue') return node;
  const extensions =
    node.namespaceUri === DRAWINGML_MAIN_NAMESPACE_URI && node.localName === 'extLst';
  const docPr = node.namespaceUri === WP_NAMESPACE_URI && node.localName === 'docPr';
  const attributes = node.attributes.map((a): OoxmlAttribute => {
    if (a.namespaceUri === RELATIONSHIPS_NAMESPACE_URI && a.value === from)
      return { ...a, value: to };
    if (docPr && !a.namespaceUri && a.localName === 'id') return { ...a, value: String(docPrId) };
    return a;
  });
  return {
    ...node,
    attributes,
    children: node.children
      .filter((child) => !(extensions && holdsSvgBlip(child)))
      .map((child) => picturePointedAt(child, from, to, docPrId)),
  } as OoxmlNode;
}

/**
 * The picture a tracked replacement can swap: a drawing with exactly one `a:blip` picture fill
 * and a one-character run unit outside a tracked deletion. Null otherwise.
 */
export function trackedPictureTarget(part: OoxmlPart, drawingNodeId: string, author: string) {
  const drawing = findNode(part, drawingNodeId);
  const blips: OoxmlElement[] = [];
  if (drawing?.kind === 'drawing') blipsOf(drawing, blips);
  const previous = blips.length === 1 ? embedOf(blips[0]!) : undefined;
  const unit = drawing && previous !== undefined ? unitOf(part, drawing.id, author) : null;
  return drawing && previous !== undefined && unit ? { drawing, previous, unit } : null;
}

/** Propose new bytes for a picture: its run is deleted, and a copy with the new bytes inserted. */
export function replacePictureTracked(
  store: TreePackageStore,
  scope: StoryScope,
  input: TrackedPictureReplacement,
  options?: ImageTransactOptions
): ImageIntentResult {
  const part = ownerPartOf(store, scope);
  if (typeof part === 'string') return refused(part);
  const control = contentControlRefusal(part, input.drawingNodeId, true);
  if (control) return refused(control === 'picture-control' ? 'picture-not-replaceable' : control);
  const target = trackedPictureTarget(part, input.drawingNodeId, input.revision.author);
  if (!target)
    return refused(fieldResultRefusal(part, input.drawingNodeId) ?? 'picture-not-replaceable');
  const { drawing, previous, unit } = target;
  return transactPackageImage(
    store,
    scope,
    (ctx, owner) => {
      let fresh: OoxmlNode | null = null;
      ctx.applyPackage((pkg: OoxmlPackage) => {
        const image = withEmbeddedImage(pkg, owner, { bytes: input.bytes, mime: input.mime });
        if (!image.ok) return pkg;
        fresh = picturePointedAt(drawing, previous, image.relationshipId, image.docPrId);
        return image.pkg;
      });
      if (!fresh) return null;
      if (!proposeSwap(ctx, owner, unit, fresh as OoxmlDrawingNode, input.revision)) return null;
      if (unit.ownInsertion) dropUnreferenced(ctx, owner, [previous]);
      return drawing.id;
    },
    options
  );
}
