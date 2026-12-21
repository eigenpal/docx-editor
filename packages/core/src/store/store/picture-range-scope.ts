// A picture replaces a text selection with the same joins as typing.
// When the intervening paragraphs leave nothing to join, preview only
// the two ends. The actual command always plans and validates every edit.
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
  if (!first.children.every(literal) || carriedFieldDepth(part, first.id)) return;
  for (let i = a; i <= b; i++) {
    if (known && i >= known.first && i <= known.last) {
      i = known.last;
      continue;
    }
    if (!clears(part, body.children[i]!)) {
      unsupported.set(part, i);
      return;
    }
  }
  const joins = known && a <= known.last + 1 && b >= known.first - 1;
  const end = paragraphOffsetIndex(first).length;
  const ops: TreeDocOp[] = [];
  if (from.offset !== end)
    ops.push({ op: 'deleteText', paragraphId: first.id, start: from.offset, end });
  if (to.offset !== 0)
    ops.push({ op: 'deleteText', paragraphId: last.id, start: 0, end: to.offset });
  const scope = withBody(part, body, { ...body, children: [first, last] });
  const point = { paragraphId: first.id, offset: from.offset };
  let refusal: string | null = null;
  if (last.children.every(literal)) {
    // Literal text cannot change eligibility at the join. Keep the existing
    // scoped picture check without simulating any edits to the selection.
    for (const op of ops) {
      refusal = validateTreeOp(scope, op);
      if (refusal) break;
    }
    refusal ??= scopedInsertImageRefusal(scope, point);
  } else {
    // A field in the suffix can forbid w:drawing (CT_Drawing, §17.3.3.9).
    // Probe after the real endpoint deletions and join.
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
