// A picture replaces a text selection with the same joins as typing.
// When the intervening paragraphs leave nothing to join, preview only
// the two ends. The actual command always plans and validates every edit.
import { listBookmarkPairs } from '../package/bookmark-list.ts';
import { isCanonicalPrimitiveCaptureActive } from '../package/canonical-primitive-capture.ts';
import { currentFieldResultsMode } from '../package/field-result-mode.ts';
import { fldSimpleInstr } from '../package/field-nodes.ts';
import { parentNodeOf } from '../package/ooxml-edit.ts';
import type { OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { parseTocInstruction } from '../package/toc-instruction.ts';
import { carriedFieldDepth } from './cross-paragraph-field.ts';
import { scopedInsertImageRefusal } from './insert-image-scope.ts';
import { previewRangeDeletion } from './range-deletion-preview.ts';
import { paragraphsRemovableWhole } from './range-paragraph-removal.ts';
import { createRecentRootCache } from './recent-root-cache.ts';
import { paragraphOffsetIndex } from './tree-op-segments.ts';
import type { TreeDocOp } from './tree-op-types.ts';
import { validateTreeOp } from './tree-op-validate.ts';
import { insertImageRefusal } from './tree-package-images.ts';
import { withBody } from './whole-body-removal.ts';

type Point = { readonly paragraphId: string; readonly offset: number };

// Only literal w:t (CT_Text, §17.3.3.31) inside w:r (CT_R, §17.3.2.25).
// Exclude hidden text, paragraph marks with properties, and revision hosts.
function literal(node: OoxmlNode): boolean {
  return (
    node.kind === 'run' &&
    node.children.length > 0 &&
    node.children.every((item) => item.kind === 'text' && item.children.length > 0)
  );
}

// Undo keeps older parts alive. Bound the full pair index separately from
// the constant-size interval and answer for each part.
const endsByRoot = createRecentRootCache<ReadonlyMap<string, string>>(8);

// The part's existing bookmark list resolves cross-paragraph pairs, duplicate
// starts and the listing limit. Index it only for a selection with markers.
// Do not match raw w:id values independently of the deletion planner.
function pairedEnds(part: OoxmlPart): ReadonlyMap<string, string> {
  const known = endsByRoot.get(part.root);
  if (known) return known;
  const index = new Map<string, string>();
  for (const pair of listBookmarkPairs(part)) {
    if (
      pair.copies === 1 &&
      pair.start.paragraphId === pair.end.paragraphId &&
      pair.start.offset < pair.end.offset
    )
      index.set(pair.startNodeId, pair.endNodeId);
  }
  endsByRoot.set(part.root, index);
  return index;
}

// Direct w:bookmarkStart (CT_Bookmark, §17.13.6.2) and w:bookmarkEnd
// (CT_MarkupRange, §17.13.6.1) around the entire literal paragraph.
// An interior pair is wholly enclosed. Both markers are body paragraph
// children, outside locked or bound controls. Dropping this pair cannot
// change any later match. Partially selected pairs use the endpoint plan.
function marked(children: readonly OoxmlNode[], ends: ReadonlyMap<string, string>): boolean {
  const start = children[0],
    end = children.at(-1);
  if (
    children.length < 3 ||
    start?.kind !== 'bookmarkStart' ||
    end?.kind !== 'bookmarkEnd' ||
    start.children.length ||
    end.children.length
  )
    return false;
  for (let i = 1; i < children.length - 1; i++) if (!literal(children[i]!)) return false;
  return ends.get(start.id) === end.id;
}

// A complete w:fldSimple (CT_SimpleField, ECMA-376 Part 1 §17.16.19)
// occupies one position in atomic mode. Leave TOCs (§17.16.5.68), locks,
// nested fields and trailing atoms to the normal selection plan.
function clears(part: OoxmlPart, node: OoxmlNode): boolean {
  if (node.kind !== 'paragraph') return false;
  let fields = false;
  for (const child of node.children) {
    if (literal(child)) continue;
    if (child.kind !== 'fldSimple' || !child.children.every(literal)) return false;
    const instruction = fldSimpleInstr(child);
    if (!instruction || parseTocInstruction(instruction)) return false;
    fields = true;
  }
  if (!fields) return true;
  if (!literal(node.children.at(-1)!) || !paragraphsRemovableWhole([node])) return false;
  return !validateTreeOp(part, {
    op: 'deleteText',
    paragraphId: node.id,
    start: 0,
    end: paragraphOffsetIndex(node).length,
  });
}

interface Checked {
  first: number;
  last: number;
  from: number;
  to: number;
  start: number;
  end: number;
  refusal: string | null;
}

// Retain one interval of verified siblings and one result per immutable part.
// Changing an offset invalidates the probe, even within the same paragraph.
const checked = new WeakMap<OoxmlPart, Checked>();
// A late unsupported paragraph must not make each toolbar subscriber
// recheck the same prefix. An interval crossing it uses the usual plan.
const unsupported = new WeakMap<OoxmlPart, number>();

/** Undefined asks the caller to run the ordinary replacement check. */
export function pictureRangeRefusal(
  part: OoxmlPart,
  from: Point,
  to: Point,
  a: number,
  b: number
): string | null | undefined {
  if (
    currentFieldResultsMode() !== 'atomic' ||
    isCanonicalPrimitiveCaptureActive() ||
    part.root.kind !== 'document' ||
    a < 0 ||
    a >= b
  )
    return;
  const blocked = unsupported.get(part);
  if (blocked !== undefined && a <= blocked && blocked <= b) return;
  const body = parentNodeOf(part, from.paragraphId);
  // Only consecutive w:p (CT_P, §17.3.1.22) directly in w:body (CT_Body,
  // §17.2.2). Never treat a table cell or a hidden paragraph as a sibling.
  if (body?.kind !== 'body' || !part.root.children.includes(body)) return;
  const first = body.children[a],
    last = body.children[b];
  if (
    first?.kind !== 'paragraph' ||
    last?.kind !== 'paragraph' ||
    first.id !== from.paragraphId ||
    last.id !== to.paragraphId
  )
    return;
  const known = checked.get(part);
  if (
    known &&
    known.from === a &&
    known.to === b &&
    known.start === from.offset &&
    known.end === to.offset
  )
    return known.refusal;
  // A w:fldChar (CT_FldChar, §17.16.18) earlier in the part can own
  // otherwise literal paragraphs. A selected field at the start can move
  // the insertion point. Keep both cases on the complete plan.
  const markedStart = first.children[0]?.kind === 'bookmarkStart';
  if ((!markedStart && !first.children.every(literal)) || carriedFieldDepth(part, first.id)) return;
  let ends: ReadonlyMap<string, string> | undefined;
  for (let i = a; i <= b; i++) {
    if (known && i >= known.first && i <= known.last) {
      i = known.last;
      continue;
    }
    const node = body.children[i]!;
    if (node.kind === 'paragraph' && node.children[0]?.kind === 'bookmarkStart') {
      ends ??= pairedEnds(part);
      if (marked(node.children, ends)) continue;
    } else if (clears(part, node)) continue;
    unsupported.set(part, i);
    return;
  }
  const joins = known && a <= known.last + 1 && b >= known.first - 1;
  const end = paragraphOffsetIndex(first).length;
  // Both markers of a fully selected pair are direct paragraph children.
  // Omit them from the two-paragraph preview only. Resolving their IDs
  // again on a synthetic root would displace the document's shared list.
  const markedEnd = last.children[0]?.kind === 'bookmarkStart';
  const left =
    markedStart && from.offset === 0 ? { ...first, children: first.children.slice(1, -1) } : first;
  const right =
    markedEnd && to.offset === paragraphOffsetIndex(last).length
      ? { ...last, children: last.children.slice(1, -1) }
      : last;
  const scope = withBody(part, body, { ...body, children: [left, right] });
  const ops: TreeDocOp[] = [];
  if (from.offset !== end)
    ops.push({ op: 'deleteText', paragraphId: first.id, start: from.offset, end });
  if (to.offset !== 0)
    ops.push({ op: 'deleteText', paragraphId: last.id, start: 0, end: to.offset });
  const point = { paragraphId: first.id, offset: from.offset };
  let refusal: string | null = null;
  if (!markedStart && last.children.every(literal)) {
    // Literal text cannot change eligibility at the join. Keep the existing
    // scoped picture check without simulating any edits to the selection.
    for (const op of ops) {
      refusal = validateTreeOp(scope, op);
      if (refusal) break;
    }
    refusal ??= scopedInsertImageRefusal(scope, point);
  } else {
    // A field in the suffix can forbid w:drawing (CT_Drawing, §17.3.3.9).
    // Apply real endpoint deletions and the join to retain partial bookmarks.
    ops.push({ op: 'joinParagraphs', firstId: first.id, secondId: last.id });
    const result = previewRangeDeletion(scope, ops);
    refusal = result.refusal ?? insertImageRefusal(result.part, point);
  }
  checked.set(part, {
    first: joins ? Math.min(a, known.first) : a,
    last: joins ? Math.max(b, known.last) : b,
    from: a,
    to: b,
    start: from.offset,
    end: to.offset,
    refusal,
  });
  return refusal;
}
