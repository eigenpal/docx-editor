// Text that replaces a range goes into the run of the first replaced character.
//
// A replacement is a deletion and an insertion. When the deletion comes first, the insertion
// sits at a run boundary, and the store gives the new text the run on its LEFT. That run can
// have a character style (`w:rStyle`, ECMA-376 Part 1 §17.3.2.29), run shading (`w:shd`,
// §17.3.2.32), or a language (`w:lang`, §17.3.2.20) that a run property write cannot copy.
//
// When the insertion comes first, with `bias: 'right'`, the new text goes into the run that
// holds the first replaced character, with all of its `w:rPr` (§17.3.2.28). The deletion then
// removes the replaced range after the new text. The automation lane replaces text in the
// same order (`automation/text-edit-ledger.ts`).
//
// The order changes only where the first replaced character's run is a plain, painted run.
// At the start of a link, a content control, or a tracked change, the deletion stays first:
// right bias would put the new text inside that container, for example in another author's
// `w:ins` (§17.13.5.18). A hidden run (`w:vanish`, §17.3.2.41) that the view does not paint
// also keeps the deletion first, so the new text does not become hidden text.

import {
  applyTreeOp,
  paragraphTextOf,
  type OoxmlPart,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import { findNode } from '../store/package/ooxml-edit.ts';
import {
  isParagraph,
  paragraphOffsetIndex,
  segmentAncestryNodeId,
} from '../store/store/tree-op-segments.ts';
import { inlineContainersOf } from '../store/store/tree-op-nodes.ts';

/**
 * The ops of a replacement, with the insertion first. The replacement is a deletion that
 * starts at the insertion point, maybe more ops that do not edit text in that paragraph (a
 * deletion across paragraphs joins the later paragraphs into it), and then the insertion.
 * Returns `ops` unchanged when `keepOrder` is set, when they do not have that shape, or when
 * the reordered ops in one paragraph do not give the same paragraph text.
 *
 * Callers set `keepOrder` in suggesting mode, where the replacement lands after the struck
 * text, and in a protected text form field, whose fill rules own the edit. `painted` tells
 * whether the view paints the character at an offset.
 */
export function insertBeforeReplacedText(
  part: OoxmlPart,
  ops: readonly TreeDocOp[],
  keepOrder: boolean,
  painted: (paragraphId: string, offset: number) => boolean = () => true
): readonly TreeDocOp[] {
  if (keepOrder || ops.length < 2) return ops;
  const remove = ops[0]!;
  const insert = ops[ops.length - 1]!;
  const between = ops.slice(1, -1);
  if (
    remove.op !== 'deleteText' ||
    insert.op !== 'insertText' ||
    remove.revision ||
    remove.textFormFieldId !== undefined ||
    remove.continuesBefore ||
    remove.continuesAfter ||
    insert.revision ||
    insert.textFormFieldId !== undefined ||
    insert.inside !== undefined ||
    insert.bias !== undefined ||
    insert.paragraphId !== remove.paragraphId ||
    insert.offset !== remove.start ||
    remove.end <= remove.start ||
    insert.text.length === 0 ||
    // Only ops that do not address text in the paragraph by offset may come between.
    between.some((op) => 'paragraphId' in op && op.paragraphId === remove.paragraphId)
  )
    return ops;
  if (!painted(remove.paragraphId, remove.start)) return ops;
  if (containerStartsAt(part, remove.paragraphId, remove.start)) return ops;
  const shift = insert.text.length;
  const reordered: TreeDocOp[] = [
    { ...insert, bias: 'right' },
    { ...remove, start: remove.start + shift, end: remove.end + shift },
    ...between,
  ];
  // A deletion across paragraphs is not applied ahead: that doubles the cost of a large
  // replacement, such as typing over the whole document. Its shape above is the check.
  if (between.length > 0) return reordered;
  const expected = textAfter(part, ops, insert.paragraphId);
  return expected !== null && expected === textAfter(part, reordered, insert.paragraphId)
    ? reordered
    : ops;
}

function textAfter(part: OoxmlPart, ops: readonly TreeDocOp[], paragraphId: string): string | null {
  let after = part;
  for (const op of ops) {
    const applied = applyTreeOp(after, op);
    if (!applied.ok) return null;
    after = applied.part;
  }
  return paragraphTextOf(after, paragraphId);
}

/** Whether an inline container that holds the character at `offset` begins at `offset`. */
function containerStartsAt(part: OoxmlPart, paragraphId: string, offset: number): boolean {
  const paragraph = findNode(part, paragraphId);
  if (!isParagraph(paragraph)) return true;
  const index = paragraphOffsetIndex(paragraph);
  const first = index.segments.find((segment) => segment.start <= offset && offset < segment.end);
  if (!first) return true;
  return inlineContainersOf(paragraph, segmentAncestryNodeId(first)).some(
    (container) => index.spanOf(container)?.start === offset
  );
}
