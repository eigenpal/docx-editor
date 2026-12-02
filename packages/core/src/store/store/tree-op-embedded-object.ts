// The tracked insert of an embedded object, and the insert point and tracked run that it shares
// with `insertDrawing` (issue 2249).
//
// `insertEmbeddedObject` proposes a `w:object` (`CT_Object`, ECMA-376 Part 1, 17.3.3.19), a
// `w:pict` (Part 4, 14.3.2.2), or a run-level `mc:AlternateContent` of those (Part 3, 7.5) in a
// `w:ins` (`CT_RunTrackChange`, Part 1, 17.13.5.18). It exists only tracked: a suggested
// replacement inserts the object's copy. Its parts come with the same package transaction.

import {
  createNodeIdAllocator,
  findNode,
  insertChildren,
  parentNodeOf,
  type EditOptions,
} from '../package/ooxml-edit.ts';
import {
  DRAWINGML_MAIN_NAMESPACE_URI,
  PIC_NAMESPACE_URI,
  RELATIONSHIPS_NAMESPACE_URI,
  WP_NAMESPACE_URI,
  type OoxmlDrawingNode,
  type OoxmlGenericElementNode,
  type OoxmlNode,
  type OoxmlParagraphNode,
  type OoxmlPart,
  type OoxmlRunPropertiesNode,
} from '../package/ooxml-tree.ts';
import { isRunChildDrawingAtom, isTrackedObjectInsert } from './tree-op-drawing-kinds.ts';
import { offsetInsideAtomicSegment } from './tree-op-insert-offset.ts';
import {
  cloneWithNewIds,
  effectiveContentLockAt,
  fromEdit,
  isBoundAt,
  TEXT_DEPS,
} from './tree-op-nodes.ts';
import { inComplexField } from './cross-paragraph-field.ts';
import { isFldSimpleNode } from '../package/field-nodes.ts';
import { nextRevisionId } from './tree-op-revision-ids.ts';
import { revisionAttributes } from './tree-op-tracked-builders.ts';
import { isTableNested } from './tree-op-section-address.ts';
import {
  isParagraph,
  paragraphLength,
  paragraphOffsetIndex,
  segmentsOf,
  splitsSurrogate,
} from './tree-op-segments.ts';
import { applyInsertTrackedRun, build as buildTrackedNode } from './tree-op-tracked.ts';
import type { RevisionAttributionInput, TreeOpRejection, TreeOpResult } from './tree-op-types.ts';
import { invalidRevisionAttribution } from './tree-op-types.ts';

/** Suggesting: propose an embedded object's run in a `w:ins`. */
export interface InsertEmbeddedObjectOp {
  /** The op's kind. */
  readonly op: 'insertEmbeddedObject';
  /** The paragraph that takes the new run. */
  readonly paragraphId: string;
  /** The UTF-16 offset of the new run in the paragraph. */
  readonly offset: number;
  /** A `w:object`, a `w:pict`, or a run-level `mc:AlternateContent` of those. */
  readonly object: OoxmlGenericElementNode;
  /** The author and date of the `w:ins`. The op exists only tracked. */
  readonly revision: RevisionAttributionInput;
  /** The run properties of the new run (`w:rPr`, Part 1, 17.3.2.28). */
  readonly runProperties?: OoxmlRunPropertiesNode;
  /** Put the `w:ins` right after the run that holds this node, in its container (`anchoredInsertRejection`). */
  readonly afterNodeId?: string;
}

/** The kinds an anchor can be: a run, or the tracked change that holds it. */
const ANCHOR_KINDS: ReadonlySet<string> = new Set(['run', 'revisionInsert', 'revisionDelete']);
/** The kinds that a new `w:ins` cannot go inside. */
const RUN_LEVEL_KINDS: ReadonlySet<string> = new Set([
  'run',
  'revisionInsert',
  'revisionDelete',
  'revisionMoveFrom',
  'revisionMoveTo',
]);

/**
 * The anchor of a swap's insert: `nodeId`, or the topmost run or tracked change above it, whose
 * parent is a paragraph or an inline container (`w:hyperlink`, Part 1, 17.16.22;
 * `w:sdtContent`, 17.5.2.36). The new `w:ins` goes right after it, so it stays in that container.
 */
export function insertAnchorOf(part: OoxmlPart, nodeId: string): string | null {
  const self = findNode(part, nodeId);
  let top: string | null = self && RUN_LEVEL_KINDS.has(self.kind) ? nodeId : null;
  for (let at = parentNodeOf(part, nodeId); at; at = parentNodeOf(part, at.id)) {
    if (!RUN_LEVEL_KINDS.has(at.kind)) break;
    top = at.id;
  }
  return top;
}

/**
 * Why a `w:ins` cannot go right after the anchor of `afterNodeId` (`insertAnchorOf`), or null.
 * The anchor must be a run or a tracked change of `paragraphId`, and `offset` must be its end.
 * The `w:ins` lands in the anchor's parent, so that point must be outside every field (a
 * complex field, Part 1, 17.16.18, or a `w:fldSimple`, 17.16.19), and
 * no content control above it may lock its content or bind it to data (`w:lock`, 17.5.2.23;
 * `w:dataBinding`, 17.5.2.6). The placement then never follows struck text into the next
 * container.
 */
export function anchoredInsertRejection(
  part: OoxmlPart,
  paragraphId: string,
  offset: number,
  afterNodeId: string
): TreeOpRejection | null {
  const paragraph = findNode(part, paragraphId);
  if (!paragraph) return 'unknown-paragraph';
  if (!isParagraph(paragraph)) return 'not-a-paragraph';
  const anchor = insertAnchorOf(part, afterNodeId);
  if (!anchor || !ANCHOR_KINDS.has(findNode(part, anchor)!.kind)) return 'invalid-range';
  // A node of another paragraph has no span in this one.
  const span = paragraphOffsetIndex(paragraph).spanOf(anchor);
  if (!span || offset !== span.end) return 'invalid-range';
  // Every atom is one offset wide, so a node's end is never inside one; fields are below.
  if (inComplexField(part, paragraph, anchor, 'after') || insideFldSimple(part, anchor, paragraph))
    return 'field-result-unsupported';
  if (effectiveContentLockAt(part, anchor).content) return 'locked';
  if (isBoundAt(part, anchor)) return 'bound';
  return null;
}

/** Whether a `w:fldSimple` (Part 1, 17.16.19) holds `nodeId` inside `paragraph`. */
function insideFldSimple(part: OoxmlPart, nodeId: string, paragraph: OoxmlNode): boolean {
  for (
    let at = parentNodeOf(part, nodeId);
    at && at.id !== paragraph.id;
    at = parentNodeOf(part, at.id)
  )
    if (isFldSimpleNode(at)) return true;
  return false;
}

/** Insert `node` in a new run inside a new `w:ins`, as the next sibling of `afterNodeId`. */
export function applyAnchoredTrackedRun(
  part: OoxmlPart,
  paragraphId: string,
  afterNodeId: string,
  node: OoxmlDrawingNode | OoxmlGenericElementNode,
  revision: RevisionAttributionInput,
  runProperties: OoxmlRunPropertiesNode | undefined,
  options: EditOptions | undefined
): TreeOpResult {
  const anchor = insertAnchorOf(part, afterNodeId)!;
  const parent = parentNodeOf(part, anchor)!;
  const index = parent.children.findIndex((child) => child.id === anchor);
  const mint = createNodeIdAllocator(part);
  const cloned = withDrawingNamespaceBindings(cloneWithNewIds(node, mint) as typeof node);
  const rPr = runProperties && {
    ...runProperties,
    children: runProperties.children.filter((c) => c.localName !== 'rPrChange'),
  };
  const props = rPr ? [cloneWithNewIds(rPr, mint)] : [];
  const run = buildTrackedNode(mint(), 'run', 'r', [], [...props, cloned]);
  const id = options?.trackedRevisionIds?.mint() ?? nextRevisionId(part)();
  const insertion = buildTrackedNode(
    mint(),
    'revisionInsert',
    'ins',
    revisionAttributes(id, revision),
    [run]
  );
  return fromEdit(insertChildren(part, parent.id, index + 1, [insertion], options), {
    dirty: [paragraphId, cloned.id],
    created: [cloned.id],
    deleted: [],
    dependencyKeys: TEXT_DEPS,
    impact: 'flow-structural',
  });
}

/**
 * Why a new drawing or object cannot go in at `offset` of `paragraphId`, or null. The point
 * must be a text boundary or the start of a drawing, an object, or a shape; never inside an
 * atom, a field's start, or between two table cells.
 */
export function insertPointRejection(
  part: OoxmlPart,
  paragraphId: string,
  offset: number,
  bias?: 'left' | 'right'
): TreeOpRejection | null {
  if (bias !== undefined && bias !== 'left' && bias !== 'right') return 'invalid-property-value';
  const paragraph = findNode(part, paragraphId);
  if (!paragraph) return 'unknown-paragraph';
  if (!isParagraph(paragraph)) return 'not-a-paragraph';
  const len = paragraphLength(paragraph);
  if (!Number.isInteger(offset) || offset < 0 || offset > len) return 'offset-out-of-range';
  if (splitsSurrogate(paragraph, offset)) return 'splits-surrogate-pair';
  if (offsetInsideAtomicSegment(paragraph, offset)) return 'invalid-range';
  const boundary = segmentsOf(paragraph).find((segment) => segment.start === offset);
  // A drawing, an object, or a shape starts a run child: the new run can go before it.
  const besideDrawing = !!boundary && isRunChildDrawingAtom(boundary.node);
  if (
    !besideDrawing &&
    boundary?.removeNodeIds &&
    boundary.removeNodeIds.length > 0 &&
    boundary.node.kind !== 'textValue' &&
    boundary.node.kind !== 'tab' &&
    boundary.node.kind !== 'hardBreak'
  )
    return 'invalid-range';
  if (isTableNested(part, paragraphId) && offset !== len && offset !== 0 && !boundary)
    return 'cross-cell-drawing';
  return null;
}

/** `drawing` with the `wp`, `a`, `pic`, and `r` bindings its copy needs; other nodes as they are. */
export function withDrawingNamespaceBindings<T extends OoxmlDrawingNode | OoxmlGenericElementNode>(
  drawing: T
): T {
  if (drawing.kind !== 'drawing') return drawing;
  const bindings = [
    { prefix: 'wp', namespaceUri: WP_NAMESPACE_URI },
    { prefix: 'a', namespaceUri: DRAWINGML_MAIN_NAMESPACE_URI },
    { prefix: 'pic', namespaceUri: PIC_NAMESPACE_URI },
    { prefix: 'r', namespaceUri: RELATIONSHIPS_NAMESPACE_URI },
  ];
  const merged = [...drawing.namespaceBindings];
  for (const binding of bindings) {
    if (!merged.some((existing) => existing.prefix === binding.prefix)) merged.push(binding);
  }
  return { ...drawing, namespaceBindings: merged };
}

/**
 * Insert `node` in a new run inside a `w:ins`, through the SAME placement typed text follows
 * (own-insertion extension, relocation past struck words). The node clones inside the tracked
 * mint, so one allocator names every new node. A replacement passes the old run's `w:rPr`,
 * without its own tracked change.
 */
export function applyTrackedRunInsert(
  part: OoxmlPart,
  paragraphId: string,
  offset: number,
  node: OoxmlDrawingNode | OoxmlGenericElementNode,
  revision: RevisionAttributionInput,
  runProperties: OoxmlRunPropertiesNode | undefined,
  options: EditOptions | undefined,
  bias?: 'left' | 'right'
): TreeOpResult {
  const paragraph = findNode(part, paragraphId) as OoxmlParagraphNode;
  let clonedId: string | null = null;
  const result = applyInsertTrackedRun(
    part,
    paragraph,
    offset,
    (mint) => {
      const cloned = withDrawingNamespaceBindings(cloneWithNewIds(node, mint) as typeof node);
      clonedId = cloned.id;
      const rPr = runProperties && {
        ...runProperties,
        children: runProperties.children.filter((c) => c.localName !== 'rPrChange'),
      };
      const props = rPr ? [cloneWithNewIds(rPr, mint)] : [];
      return buildTrackedNode(mint(), 'run', 'r', [], [...props, cloned]);
    },
    revision,
    options,
    1,
    bias
  );
  if (!result.ok) return result;
  // The tracked apply reports the text-lane effect; a drawing or an object moves geometry
  // beyond the line, so it keeps the drawing ops' impact and created set.
  return {
    ...result,
    effect: {
      dirty: [paragraph.id, ...(clonedId !== null ? [clonedId] : [])],
      created: clonedId !== null ? [clonedId] : [],
      deleted: [],
      dependencyKeys: TEXT_DEPS,
      impact: 'flow-structural',
    },
  };
}

/** Why `op` cannot apply to `part`, or null. */
export function validateInsertEmbeddedObject(
  part: OoxmlPart,
  op: InsertEmbeddedObjectOp
): TreeOpRejection | null {
  const point =
    op.afterNodeId !== undefined
      ? anchoredInsertRejection(part, op.paragraphId, op.offset, op.afterNodeId)
      : insertPointRejection(part, op.paragraphId, op.offset);
  if (point) return point;
  if (!op.object || !isTrackedObjectInsert(op.object)) return 'not-a-drawing';
  if (op.runProperties && op.runProperties.kind !== 'runProperties')
    return 'invalid-property-value';
  // `CT_TrackChange` requires `@w:author` to attribute and resolve the proposal.
  if (!op.revision || invalidRevisionAttribution(op.revision)) return 'invalid-property-value';
  return null;
}

/** Apply `op`: the object's run, in a `w:ins`, at its offset. */
export function applyInsertEmbeddedObject(
  part: OoxmlPart,
  op: InsertEmbeddedObjectOp,
  options?: EditOptions
): TreeOpResult {
  const rejection = validateInsertEmbeddedObject(part, op);
  if (rejection) return { ok: false, reason: rejection };
  if (op.afterNodeId !== undefined)
    return applyAnchoredTrackedRun(
      part,
      op.paragraphId,
      op.afterNodeId,
      op.object,
      op.revision,
      op.runProperties,
      options
    );
  return applyTrackedRunInsert(
    part,
    op.paragraphId,
    op.offset,
    op.object,
    op.revision,
    op.runProperties,
    options
  );
}
