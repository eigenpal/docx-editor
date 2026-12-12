import { findNode } from '../package/ooxml-edit.ts';
import { MAX_INLINE_CONTAINER_DEPTH } from '../package/ooxml-shared.ts';
import type { OoxmlPart } from '../package/ooxml-tree.ts';
import { parentOf } from './tree-op-nodes.ts';

/**
 * Whether a tracked deletion strikes this content control whole.
 *
 * A `w:del` (`CT_RunTrackChange`, ECMA-376 Part 1, 17.13.5.14) or a `w:moveFrom`
 * (`CT_RunTrackChange`, 17.13.5.22) may wrap an inline `w:sdt` (`CT_SdtRun`, 17.5.2.31).
 * Every run in that control is then deleted content, and its text must be `w:delText`
 * (`CT_Text`, 17.3.3.7). The control, prompt included, has
 * no live place for new text: text written into it is `w:t` under the deletion, or a tracked
 * insertion nested in it, and an accept of that deletion takes the new text with it.
 *
 * So typing never fills such a control. The keyboard names no owner for it and the text
 * lands beside the deletion, as it does from any struck text. A write that names it as the
 * owner is refused. A deletion INSIDE the control is different: the control stays live.
 */
export function isStruckControl(part: OoxmlPart, controlId: string): boolean {
  if (findNode(part, controlId)?.kind !== 'contentControl') return false;
  let ancestor = parentOf(part, controlId);
  for (let depth = 0; ancestor && depth <= MAX_INLINE_CONTAINER_DEPTH; depth += 1) {
    if (ancestor.kind === 'paragraph') return false;
    if (ancestor.kind === 'revisionDelete' || ancestor.kind === 'revisionMoveFrom') return true;
    ancestor = parentOf(part, ancestor.id);
  }
  return false;
}

/**
 * The refusal of a value written into a control that a tracked deletion strikes whole: the
 * value would be live text under that deletion, tracked or not. Null for any other op.
 */
export function struckControlValueRefusal(
  part: OoxmlPart,
  op: { readonly op: string; readonly controlId?: string }
): 'deleted-content-control' | null {
  return op.op === 'setContentControlValue' &&
    op.controlId !== undefined &&
    isStruckControl(part, op.controlId)
    ? 'deleted-content-control'
    : null;
}
