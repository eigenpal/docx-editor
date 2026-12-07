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

import type { OoxmlPart, TreeDocOp } from '@docx-editor.dev/core/store';
import { findNode } from '../store/package/ooxml-edit.ts';
import {
  isParagraph,
  paragraphOffsetIndex,
  segmentAncestryNodeId,
} from '../store/store/tree-op-segments.ts';
import { inlineContainersOf } from '../store/store/tree-op-nodes.ts';
import { inComplexField } from '../store/store/cross-paragraph-field.ts';
import { bookmarkMarkerWithin } from '../store/store/tree-op-bookmark-edits.ts';
import { promptsIn } from './surface-prompt-deletion.ts';
import { paragraphLinesFor } from '../layout/paragraph-lines.ts';
import type { SemanticLayout } from '../layout/semantic-records.ts';

/** Whether the layout paints the character at `offset` of the paragraph: the `painted` test. */
export function paintsOffset(layout: SemanticLayout, paragraphId: string, offset: number): boolean {
  return paragraphLinesFor(layout, paragraphId).some(({ line }) =>
    line.spans.some(
      (span) =>
        span.range.paragraphId === paragraphId &&
        span.range.start <= offset &&
        offset < span.range.end
    )
  );
}

/**
 * The ops of a replacement, with the insertion first. The replacement is a deletion that
 * starts at the insertion point, maybe more ops that do not edit text in that paragraph (a
 * deletion across paragraphs joins the later paragraphs into it), and then the insertion.
 * Returns `ops` unchanged when `keepOrder` is set, when they do not have that shape, or when
 * the insert could land outside the first replaced character's run. The ops are not applied
 * ahead: on a large document each apply costs a whole-part rebuild per keystroke.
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
  if (insertLandsElsewhere(part, remove.paragraphId, remove.start)) return ops;
  // A bookmark edge (`w:bookmarkStart`/`w:bookmarkEnd`, §17.13.6.2, §17.13.6.1) inside the
  // range: the deletion first moves it to the range start, ahead of the new text, so text
  // typed over a bookmark's end stays outside the bookmark.
  if (bookmarkMarkerWithin(part, remove.paragraphId, remove.start, remove.end)) return ops;
  const shift = insert.text.length;
  return [
    { ...insert, bias: 'right' },
    { ...remove, start: remove.start + shift, end: remove.end + shift },
    ...between,
  ];
}

/**
 * Whether a right-bias insert at `offset` could land anywhere but in the run of the character
 * at `offset`, or join a container the replaced text does not own. Then the deletion stays
 * first. That is so in these cases:
 *
 * - The character is an atom outside a run, or it is in a complex field result.
 * - Placeholder text holds the character or ends at `offset`.
 * - The character is struck (`w:del`, §17.13.5.14, or `w:moveFrom`): the store moves an
 *   insert past the deletion.
 * - An inline container that holds the character begins at `offset`.
 */
function insertLandsElsewhere(part: OoxmlPart, paragraphId: string, offset: number): boolean {
  const paragraph = findNode(part, paragraphId);
  if (!isParagraph(paragraph)) return true;
  const index = paragraphOffsetIndex(paragraph);
  const first = index.segments.find((segment) => segment.start <= offset && offset < segment.end);
  if (!first || !first.runId || first.removeNodeIds) return true;
  // Text typed into or at the end of placeholder text replaces the whole placeholder
  // (`w:showingPlcHdr`, §17.5.2.39), so the shifted deletion would miss.
  if (promptsIn(part, paragraphId).some((prompt) => prompt.start <= offset && offset <= prompt.end))
    return true;
  // A complex field result (`w:fldChar`, §17.16.18): a replacement of the whole field must
  // not leave the new text inside the result it removes.
  if (inComplexField(part, paragraph, first.runId)) return true;
  return inlineContainersOf(paragraph, segmentAncestryNodeId(first)).some(
    (container) =>
      container.kind === 'revisionDelete' ||
      container.kind === 'revisionMoveFrom' ||
      index.spanOf(container)?.start === offset
  );
}
